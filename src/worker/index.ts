import { runMigrations } from "@/db/migrate";
import { failOrphanedAnalyses } from "@/lib/analysis/run";
import { claimNext, completeJob, failJob, requeueStale, type ClaimedJob } from "@/lib/jobs";
import { BudgetExceededError } from "@/lib/usage";
import { handlers, startupMaintenance } from "./handlers";

const CONCURRENCY = 3;
const IDLE_POLL_MS = 1_000;

let stopping = false;

async function runOne(job: ClaimedJob): Promise<void> {
  const handler = handlers[job.type];
  if (!handler) {
    await failJob(job, new Error(`No handler for job type "${job.type}"`), { blocked: true });
    return;
  }
  const started = Date.now();
  console.log(`[worker] ▶ ${job.type} ${job.id} (attempt ${job.attempts})`);
  try {
    const result = await handler(job.payload, job);
    await completeJob(job.id, result ?? null);
    console.log(`[worker] ✓ ${job.type} ${job.id} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (err) {
    const blocked = err instanceof BudgetExceededError;
    console.error(`[worker] ✗ ${job.type} ${job.id}:`, err instanceof Error ? err.message : err);
    await failJob(job, err, { blocked });
  }
}

async function lane(n: number): Promise<void> {
  while (!stopping) {
    let job: ClaimedJob | null = null;
    try {
      job = await claimNext();
    } catch (err) {
      console.error(`[worker] lane ${n} claim failed:`, err);
    }
    if (!job) {
      await new Promise((r) => setTimeout(r, IDLE_POLL_MS));
      continue;
    }
    await runOne(job);
  }
}

async function main() {
  await runMigrations();
  const stale = await requeueStale(0);
  const orphaned = await failOrphanedAnalyses();
  if (stale.requeued || stale.interrupted || orphaned)
    console.log(`[worker] after restart: ${stale.requeued} job(s) requeued, ${stale.interrupted} paid job(s) not re-run, ${orphaned} analysis(es) marked interrupted`);
  await startupMaintenance().catch((e) => console.error("[maintenance]", e));
  const maint = setInterval(() => startupMaintenance().catch((e) => console.error("[maintenance]", e)), 6 * 3600 * 1000);
  maint.unref();
  console.log(`[worker] ready, ${CONCURRENCY} lanes, handlers: ${Object.keys(handlers).join(", ") || "(none)"}`);
  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => lane(i)));
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    stopping = true;
    setTimeout(() => process.exit(0), 200);
  });
}

main().catch((err) => {
  console.error("[worker] fatal:", err);
  process.exit(1);
});
