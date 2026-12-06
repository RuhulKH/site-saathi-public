import type { Session } from "@site-saathi/auth";

import type { RequestLog } from "./access/log";
import type { AccessResolver } from "./access/resolver";
import type { KycKeys } from "./lib/crypto";
import type { JobProducer } from "./lib/jobs";
import type { SiteLive } from "./lib/live";
import type { FileStore } from "./lib/storage";

/**
 * The context every procedure starts from. It carries no data client: the procedure builders add
 * `ctx.db` (scoped to the call's tenant and site) once access is resolved (spec 0004).
 */
export type Context = {
  session: Session | null;
  resolver: AccessResolver;
  /** The request's evlog wide event; null outside an HTTP request. */
  log: RequestLog | null;
  /** evlog's request id, or one the server made; every audit entry of the call carries it (spec 0006). */
  requestId: string;
  /** The status snapshot cache, site events after commit, the hold rate limit, and the published map cache. */
  live: SiteLive;
  /** Background jobs a call starts after commit, such as preparing an uploaded plan (spec 0007). */
  jobs: JobProducer;
  /** Spec 0017: the KYC master keys and fingerprint key, parsed and checked at startup. Never logged or stored. */
  kyc: KycKeys;
  /** Spec 0017: deletes a KYC file after the commit that removed its row (a PAN and Form 60 switch). */
  fileStore: FileStore;
  /**
   * Spec 0018, AC-18: the first `X-Forwarded-For` address of a call that came through Caddy, for the public launch
   * page's per address limit; null for the Next server's own renders on the internal network, which are not limited.
   */
  forwardedFor: string | null;
  /** Spec 0018, AC-7: the server switch for online self registration (`SELF_REGISTRATION`), off until OTP (#14). */
  selfRegistration: boolean;
};
