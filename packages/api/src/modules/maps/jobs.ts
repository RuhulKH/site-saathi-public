import { jobId } from "../../lib/jobs";

/** The `plans` job id of a version's preparation, `plan-<id>-prepare`: the server and the sweeper share it. */
export const prepareJobId = (layoutMapId: string) => jobId("plan", layoutMapId, "prepare");
