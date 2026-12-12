import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { jobs } from "@/db/schema";

export type JobType = "setup_business" | "discover_area" | "deep_enrich" | "run_analysis" | "refresh_profile";

export type EnqueueOptions = {
  /** If a queued or running job has this key, no new job is created. */
  dedupeKey?: string;
  maxAttempts?: number;
  delayMs?: number;
};

/**
 * Jobs that spend Tavily credits or Claude dollars run once: a failure is reported, not retried
 * (retrying would pay again). Free open-data scans retry, since Overpass often times out.
 */
export function defaultAttempts(type: JobType, payload: Record<string, unknown>): number {
  if (type === "discover_area") return payload.web ? 1 : 2;
  return 1;
}

export async function enqueue(
  type: JobType,
  payload: Record<string, unknown>,
  opts: EnqueueOptions = {},
): Promise<string> {
  if (opts.dedupeKey) {
    const existing = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.dedupeKey, opts.dedupeKey), inArray(jobs.status, ["queued", "running"])))
      .limit(1);
    if (existing[0]) return existing[0].id;
  }
  const [row] = await db
    .insert(jobs)
    .values({
      type,
      payload,
      maxAttempts: opts.maxAttempts ?? defaultAttempts(type, payload),
      runAfter: new Date(Date.now() + (opts.delayMs ?? 0)),
      dedupeKey: opts.dedupeKey,
    })
    .returning({ id: jobs.id });
  return row.id;
}

export type ClaimedJob = typeof jobs.$inferSelect;

/** Atomically claims the oldest runnable job, or returns null. */
export async function claimNext(): Promise<ClaimedJob | null> {
  const now = Date.now();
  // A single UPDATE ... RETURNING is atomic in SQLite, so two workers can't claim the same job.
  const rows = await db
    .update(jobs)
    .set({ status: "running", lockedAt: new Date(now), attempts: sql`${jobs.attempts} + 1` })
    .where(
      eq(
        jobs.id,
        sql`(select ${jobs.id} from ${jobs} where ${jobs.status} = 'queued' and ${jobs.runAfter} <= ${now} order by ${jobs.runAfter} asc limit 1)`,
      ),
    )
    .returning();
  return rows[0] ?? null;
}

export async function completeJob(id: string, result: Record<string, unknown> | null = null) {
  await db.update(jobs).set({ status: "done", result, error: null, lockedAt: null }).where(eq(jobs.id, id));
}

/** Failed jobs retry with exponential backoff; `blocked` (e.g. budget) jobs never retry on their own. */
export async function failJob(job: ClaimedJob, err: unknown, opts: { blocked?: boolean } = {}) {
  const message = err instanceof Error ? err.message : String(err);
  if (opts.blocked) {
    await db.update(jobs).set({ status: "blocked", error: message, lockedAt: null }).where(eq(jobs.id, job.id));
    return;
  }
  const retry = job.attempts < job.maxAttempts;
  await db
    .update(jobs)
    .set({
      status: retry ? "queued" : "error",
      error: message,
      lockedAt: null,
      runAfter: new Date(Date.now() + 2 ** job.attempts * 5_000),
    })
    .where(eq(jobs.id, job.id));
}

/** Jobs left "running" by a crashed worker go back to the queue. */
/**
 * Jobs left "running" by a worker that stopped mid-job. Ones with attempts left are queued again;
 * ones without (every paid job) are marked as errors instead of silently paying twice.
 */
export async function requeueStale(maxAgeMs = 15 * 60_000): Promise<{ requeued: number; interrupted: number }> {
  const stale = and(eq(jobs.status, "running"), lte(jobs.lockedAt, new Date(Date.now() - maxAgeMs)));
  const requeued = await db
    .update(jobs)
    .set({ status: "queued", lockedAt: null })
    .where(and(stale, sql`${jobs.attempts} < ${jobs.maxAttempts}`))
    .returning({ id: jobs.id });
  const interrupted = await db
    .update(jobs)
    .set({ status: "error", lockedAt: null, error: "Interrupted when the worker stopped; not retried, to avoid paying twice. Run it again." })
    .where(stale)
    .returning({ id: jobs.id });
  return { requeued: requeued.length, interrupted: interrupted.length };
}

export async function activeJobs() {
  return db
    .select({ id: jobs.id, type: jobs.type, status: jobs.status, payload: jobs.payload, error: jobs.error })
    .from(jobs)
    .where(inArray(jobs.status, ["queued", "running", "blocked"]))
    .orderBy(asc(jobs.createdAt));
}
