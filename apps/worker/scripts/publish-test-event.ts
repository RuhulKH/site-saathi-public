// Working example for live updates (spec 0001, AC-4).
// Usage, from apps/worker: bun run publish-test-event <siteId>
import { SITE_ID_PATTERN, siteChannel } from "@site-saathi/api/lib/events";

import { createPublisher } from "../src/services";

const siteId = process.argv[2] ?? "demo";
if (!SITE_ID_PATTERN.test(siteId)) {
  console.error(`Invalid site id: ${siteId}`);
  process.exit(1);
}

const publisher = createPublisher();
// Not one of the typed site events: screens ignore it, and /dev/events shows it.
const event = {
  type: "test.ping",
  siteId,
  plotId: null,
  status: null,
  statusVersion: null,
  at: new Date().toISOString(),
};
await publisher.publish(siteChannel(siteId), JSON.stringify(event));
console.log(`Published ${event.type} to site ${siteId} at ${event.at}`);
await publisher.quit();
process.exit(0);
