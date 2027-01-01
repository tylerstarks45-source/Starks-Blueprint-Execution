import { claimNextJob, updateJobCheckpoint } from "../../lib/runtime/jobs";
import { registerRuntimeWorker } from "../../lib/runtime/workers";

const [jobId, workerId] = process.argv.slice(2);
if (!jobId || !workerId) {
  console.error("usage: phase16-crashing-worker <jobId> <workerId>");
  process.exit(2);
}

const worker = await registerRuntimeWorker({ workerId, workerKind: "runtime", capacity: 1, metadata: { fixture: "phase16-crash" } });
const claimed = await claimNextJob({ workerId: worker.workerId, workerDbId: worker.id, jobIds: [jobId], leaseMs: 5_000 });
if (!claimed) {
  console.error("fixture could not claim target job");
  process.exit(3);
}
await updateJobCheckpoint({
  jobId,
  workerId: worker.workerId,
  claimToken: claimed.claimToken!,
  workerDbId: worker.id,
  stage: "process-terminated-after-checkpoint",
  progress: 50,
});
console.log(JSON.stringify({ jobId, workerId: worker.workerId, checkpointed: true }));
// Keep the process alive after the checkpoint commit. The parent test terminates it
// externally, reproducing the durable state left by a crashed/killed worker.
setInterval(() => {}, 1_000);
