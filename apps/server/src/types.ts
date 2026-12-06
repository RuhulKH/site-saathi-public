import type { Session } from "@site-saathi/auth";
import type { EvlogVariables } from "evlog/hono";

import type { CloseMark } from "./events/hub";

export type AppEnv = {
  Variables: EvlogVariables["Variables"] & {
    session: Session;
    /** Set by the events route before the session is read (spec 0004, AC-14, AC-23). */
    closeMark?: CloseMark;
  };
};
