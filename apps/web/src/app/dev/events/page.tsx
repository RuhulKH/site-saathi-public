import { LiveEvents } from "./live-events";

/** Development only (the shared `dev/layout.tsx` returns 404 in production): watch a site's live stream to check the wiring (spec 0001, AC-4). */
export default function DevEventsPage() {
  return <LiveEvents />;
}
