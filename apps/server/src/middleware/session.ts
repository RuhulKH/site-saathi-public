import { createMiddleware } from "hono/factory";

import { auth } from "../services";
import type { AppEnv } from "../types";

/** Rejects anonymous requests with 401 and puts the session on the context. */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: "unauthorized" }, 401);
  }
  c.set("session", session);
  await next();
});
