import { Hono } from "hono";
import { body, noStore, query, requireUser } from "../../http/helpers";
import type { AppEnv } from "../../http/types";
import { finalizeSchema, finalizeUpload, listAssets, listQuery } from "./service";

export const assetRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    return c.json(await listAssets(c.get("deps"), user, query(c, listQuery)));
  })
  .post("/", async (c) => {
    const user = requireUser(c);
    noStore(c);
    const { asset, created } = await finalizeUpload(
      c.get("deps"),
      user,
      await body(c, finalizeSchema),
    );
    return c.json(asset, created ? 201 : 200);
  });
