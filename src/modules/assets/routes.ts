import { Hono } from "hono";
import { body, noStore, requireUser } from "../../http/helpers";
import type { AppEnv } from "../../http/types";
import { finalizeSchema, finalizeUpload } from "./service";

export const assetRoutes = new Hono<AppEnv>().post("/", async (c) => {
  const user = requireUser(c);
  noStore(c);
  const { asset, created } = await finalizeUpload(
    c.get("deps"),
    user,
    await body(c, finalizeSchema),
  );
  return c.json(asset, created ? 201 : 200);
});
