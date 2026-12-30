import sharp from "sharp";
import { expect, it } from "vitest";
import { shrink } from "./pictures";

/** Noise, so that the file has the size of a photo. */
const photo = (width: number, height: number) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: "#888",
      noise: { type: "gaussian", mean: 128, sigma: 40 },
    },
  });

it("keeps small and animated pictures, and turns a photo that lies on its side", async () => {
  expect(await shrink(await photo(400, 400).jpeg().toBuffer())).toEqual({ skipped: "small" });
  const frame = await photo(600, 600).png().toBuffer();
  const gif = await sharp([frame, await photo(600, 600).png().toBuffer()], {
    join: { animated: true },
  })
    .gif()
    .toBuffer();
  expect(await shrink(gif)).toEqual({ skipped: "animated" });
  const side = await photo(1200, 800).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const made = await shrink(side);
  if ("skipped" in made) throw new Error(made.skipped);
  const { width, height } = await sharp(made.copies[0]!.bytes).metadata();
  expect([made.copies.length, width, height]).toEqual([1, 480, 720]);
}, 30_000);
