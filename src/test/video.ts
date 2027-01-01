import type { VideoProvider } from "../modules/video";

/** A provider under the test's control. Clips have the length that was asked for. */
export const fakeProvider = (
  p: Pick<VideoProvider, "name" | "submit" | "check"> & Partial<VideoProvider>,
): VideoProvider => ({
  model: `${p.name}-model`,
  paid: false,
  clipSeconds: (seconds) => seconds,
  ...p,
});
