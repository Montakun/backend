import { z } from "zod";

/**
 * Timeline JSON, SRS sheet CSDL §11. Validated on both client and server.
 * tracks[0] is the top track (drawn last). Times are in seconds.
 */
export const TIMELINE_SCHEMA_VERSION = 1;

const transform = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  scale: z.number().min(0.1).max(4),
  rotation: z.number(),
});

const clipBase = z.object({
  id: z.string().min(1),
  start: z.number().min(0),
  duration: z.number().min(0.1),
});

export const videoClipSchema = clipBase.extend({
  type: z.literal("video"),
  assetId: z.string().min(1),
  trimStart: z.number().min(0),
  speed: z.number().min(0.5).max(2),
  transform,
  fit: z.enum(["contain", "cover"]),
  opacity: z.number().min(0).max(1),
  volume: z.number().min(0).max(2),
  fadeIn: z.number().min(0).optional(),
  fadeOut: z.number().min(0).optional(),
});

export const imageClipSchema = clipBase.extend({
  type: z.literal("image"),
  assetId: z.string().min(1),
  transform,
  fit: z.enum(["contain", "cover"]),
  opacity: z.number().min(0).max(1),
  fadeIn: z.number().min(0).optional(),
  fadeOut: z.number().min(0).optional(),
});

export const textClipSchema = clipBase.extend({
  type: z.literal("text"),
  text: z.object({
    content: z.string().min(1).max(500),
    font: z.string(),
    size: z.number().positive(),
    bold: z.boolean().optional(),
    color: z.string(),
    background: z.object({ color: z.string(), opacity: z.number().min(0).max(1) }).optional(),
    stroke: z.object({ color: z.string(), width: z.number().min(0) }).optional(),
    align: z.enum(["left", "center", "right"]),
    maxWidth: z.number().min(0).max(1),
  }),
  transform,
  opacity: z.number().min(0).max(1),
  fadeIn: z.number().min(0).optional(),
  fadeOut: z.number().min(0).optional(),
});

export const audioClipSchema = clipBase.extend({
  type: z.literal("audio"),
  assetId: z.string().min(1),
  trimStart: z.number().min(0),
  volume: z.number().min(0).max(2),
  fadeIn: z.number().min(0).optional(),
  fadeOut: z.number().min(0).optional(),
});

export const clipSchema = z.discriminatedUnion("type", [
  videoClipSchema,
  imageClipSchema,
  textClipSchema,
  audioClipSchema,
]);

export const trackSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["video", "text", "audio"]),
  name: z.string(),
  hidden: z.boolean().optional(),
  locked: z.boolean().optional(),
  muted: z.boolean().optional(),
  main: z.boolean().optional(),
  clips: z.array(clipSchema),
});

export const timelineSchema = z
  .object({
    schemaVersion: z.literal(TIMELINE_SCHEMA_VERSION),
    settings: z.object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      fps: z.number().int().positive(),
      aspect: z.enum(["16:9", "9:16"]),
      background: z.string(),
    }),
    tracks: z.array(trackSchema),
  })
  .superRefine((tl, ctx) => {
    const ids = new Set<string>();
    tl.tracks.forEach((track, ti) => {
      const sorted = [...track.clips].sort((a, b) => a.start - b.start);
      sorted.forEach((clip, ci) => {
        if (ids.has(clip.id))
          ctx.addIssue({ code: "custom", message: `Duplicate clip id ${clip.id}` });
        ids.add(clip.id);
        const allowed = track.kind === "video" ? ["video", "image"] : [track.kind];
        if (!allowed.includes(clip.type))
          ctx.addIssue({
            code: "custom",
            path: ["tracks", ti],
            message: `Clip ${clip.id} (${clip.type}) does not belong on a ${track.kind} track`,
          });
        const next = sorted[ci + 1];
        if (next && clip.start + clip.duration > next.start + 1e-6)
          ctx.addIssue({
            code: "custom",
            path: ["tracks", ti],
            message: `Clips ${clip.id} and ${next.id} overlap`,
          });
        if ("fadeIn" in clip && (clip.fadeIn ?? 0) + (clip.fadeOut ?? 0) > clip.duration + 1e-6)
          ctx.addIssue({ code: "custom", message: `Fades longer than clip ${clip.id}` });
      });
    });
  });

export type Timeline = z.infer<typeof timelineSchema>;
export type Track = z.infer<typeof trackSchema>;
export type Clip = z.infer<typeof clipSchema>;
export type VideoClip = z.infer<typeof videoClipSchema>;
export type AudioClip = z.infer<typeof audioClipSchema>;

export function emptyTimeline(aspect: "16:9" | "9:16" = "9:16"): Timeline {
  const [width, height] = aspect === "9:16" ? [720, 1280] : [1280, 720];
  return {
    schemaVersion: TIMELINE_SCHEMA_VERSION,
    settings: { width, height, fps: 30, aspect, background: "#000000" },
    tracks: [
      { id: "t_text1", kind: "text", name: "Text 1", clips: [] },
      { id: "t_video1", kind: "video", name: "Main", main: true, clips: [] },
      { id: "t_audio1", kind: "audio", name: "Music", clips: [] },
    ],
  };
}
