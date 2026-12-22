import type { MediaScanner, ScannedMedia } from "./checker";

/**
 * NSFW check of uploaded images (and video posters) at publish time, with Montakun's own image
 * classifier: CLIP ViT-B/16 fine-tuned on 4 classes (safe, suggestive, explicit, violence),
 * exported to ONNX int8 (models/moderation.int8.onnx, trained on an H100, test accuracy 97.3%,
 * sensitive recall 98.8%). It runs in the backend process on the CPU, about 80 ms an image.
 *
 * A flagged prompt lands in pending_review (the admin "flagged" queue) instead of going live.
 * Fails closed: an unreadable file or a model error also sends the prompt to review.
 */
export interface NsfwModelMeta {
  classes: string[];
  sensitive_classes: string[];
  sensitive_threshold: number;
  input_name: string;
  input_size: number;
  mean: number[];
  std: number[];
}

/** Class probabilities of one image, in the order of meta.classes. */
export type ImageClassifier = (bytes: Uint8Array) => Promise<number[]>;

export interface NsfwScannerOptions {
  classify: ImageClassifier;
  classes: string[];
  /** Bytes of a stored key, or null if it is missing. */
  read: (key: string) => Promise<Uint8Array | null>;
  /** Flag when the summed probability of the sensitive classes is at least this. */
  threshold: number;
  /** "review": a video with no poster frame is flagged; "allow": it passes unscanned. */
  videoWithoutPoster: "review" | "allow";
  /** Larger files are flagged for review instead of decoded. */
  maxBytes?: number;
}

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

export function nsfwScanner(opts: NsfwScannerOptions): MediaScanner {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const safe = opts.classes.indexOf("safe");
  return {
    async scan(media: ScannedMedia) {
      const key = media.mime.startsWith("image/") ? media.key : media.posterKey;
      if (!key) return opts.videoWithoutPoster === "review" ? ["media_scan:video_no_poster"] : [];
      let bytes: Uint8Array | null;
      try {
        bytes = await opts.read(key);
      } catch {
        bytes = null;
      }
      if (!bytes || bytes.length === 0) return ["media_scan:unreadable"];
      if (bytes.length > maxBytes) return ["media_scan:too_large"];
      let probs: number[];
      try {
        probs = await opts.classify(bytes);
      } catch (err) {
        console.error("media scan failed", key, err);
        return ["media_scan:error"];
      }
      const sensitive = 1 - (probs[safe] ?? 0);
      if (sensitive < opts.threshold) return [];
      // Report the most likely sensitive class with the total sensitive probability.
      let top = -1;
      probs.forEach((p, i) => {
        if (i !== safe && (top < 0 || p > probs[top]!)) top = i;
      });
      return [`nsfw_model:${opts.classes[top] ?? "sensitive"}:${sensitive.toFixed(2)}`];
    },
  };
}

/** Numerically stable softmax. */
export function softmax(logits: ArrayLike<number>): number[] {
  const xs = Array.from(logits);
  const max = Math.max(...xs);
  const exps = xs.map((x) => Math.exp(x - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

/**
 * Loads the ONNX model once (on the first scan) and classifies images with it.
 * Preprocessing matches training: short side to input_size (bicubic), center crop, RGB,
 * normalised with the CLIP mean/std, NCHW float32.
 */
export function onnxClassifier(modelPath: string, meta: NsfwModelMeta): ImageClassifier {
  type Session = {
    run(feeds: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> }>>;
    outputNames: readonly string[];
  };
  let ready: Promise<{ session: Session; Tensor: new (...a: never[]) => unknown }> | undefined;
  const load = () =>
    (ready ??= (async () => {
      const ort = await import("onnxruntime-node");
      const session = (await ort.InferenceSession.create(modelPath, {
        // One small shared CPU: keep inference on one thread so requests stay responsive.
        intraOpNumThreads: 1,
        interOpNumThreads: 1,
        graphOptimizationLevel: "all",
      })) as unknown as Session;
      return { session, Tensor: ort.Tensor as never };
    })().catch((err) => {
      ready = undefined; // try again on the next scan
      throw err;
    }));
  const size = meta.input_size;
  const plane = size * size;

  return async (bytes) => {
    const [{ session, Tensor }, { default: sharp }] = await Promise.all([load(), import("sharp")]);
    const { data } = await sharp(bytes, { animated: false, limitInputPixels: 100_000_000 })
      .rotate()
      .removeAlpha()
      .resize(size, size, { fit: "cover", position: "centre", kernel: "cubic" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const input = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++)
      for (let c = 0; c < 3; c++)
        input[c * plane + i] = (data[i * 3 + c]! / 255 - meta.mean[c]!) / meta.std[c]!;
    const tensor = new (
      Tensor as unknown as new (type: string, data: Float32Array, dims: number[]) => unknown
    )("float32", input, [1, 3, size, size]);
    const out = await session.run({ [meta.input_name]: tensor });
    return softmax(out[session.outputNames[0]!]!.data);
  };
}
