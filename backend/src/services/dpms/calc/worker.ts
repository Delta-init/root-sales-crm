/**
 * DPMS Task 07: the calculation worker and the scheduler. Both are off unless the environment switches them on
 * (DPMS_CALC_WORKER=on, DPMS_CALC_SCHEDULER=on); no environment does by default, and the isolated checks call
 * processNext and schedulerTick directly.
 *
 * A worker claims one queued run (or one whose lease expired: its worker died) with a single atomic update, keeps its
 * lease alive with a heartbeat after every chunk, and stops if the run was cancelled or the lease was taken over.
 * Results are written per chunk, at most one per run and entity, so a recovered run resumes where it stopped. The
 * run becomes COMPLETED, and its results visible, in one update made only by the worker that holds the lease.
 */
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { DpmsCalcResult, DpmsCalcRun, DpmsCalcSchedule, type IDpmsCalcRun } from "../../../models/dpms/calcModels.js";
import { tenant } from "../data/common.js";
import { audit } from "../scorecard/common.js";
import { loadOrgSnapshot, takeOrgSnapshot } from "../scorecard/orgSnapshot.js";
import { calculateEmployees, calculateUnits, newRunContext, type CalcDraft } from "./engine.js";
import { createRun, globalBlockers, revalidateRun, runPeriod } from "./runs.js";

/** A positive whole number from the environment, or the default: a blank or bad value never means zero. */
const envInt = (name: string, fallback: number, max: number) => { const n = Math.floor(Number(process.env[name])); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback; };
const LEASE_MS = () => envInt("DPMS_CALC_LEASE_MS", 5 * 60_000, 60 * 60_000);
const CHUNK = () => envInt("DPMS_CALC_CHUNK", 250, 5000);
export const workerId = () => `${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;

class LeaseLost extends Error {}
class SimulatedCrash extends Error {}
let crashAfterChunks: number | null = null;
let failEntity: string | null = null;

/** Isolated tests only: the process "dies" after n chunks (no status written, the lease left to expire). */
export function simulateCalcCrash(afterChunks: number | null) {
  if (process.env.NODE_ENV !== "test") throw new Error("Crash simulation is for isolated tests only");
  crashAfterChunks = afterChunks;
}
/** Isolated tests only: this entity's calculation throws, to show the others are unaffected. */
export function simulateEntityFailure(entity: string | null) {
  if (process.env.NODE_ENV !== "test") throw new Error("Failure simulation is for isolated tests only");
  failEntity = entity;
}

/** Claims the oldest queued run, or a running one whose lease expired. Atomic: two workers never hold one run. */
async function claim(owner: string, runId?: string): Promise<IDpmsCalcRun | null> {
  const now = new Date();
  // A dead worker's run is taken over even if it was cancelled meanwhile: the new owner then finishes it as cancelled.
  const f: Record<string, unknown> = { tenant: tenant(), $or: [{ status: "QUEUED", cancelRequested: false }, { status: "RUNNING", "lease.until": { $lt: now } }] };
  if (runId) f.runId = runId;
  return DpmsCalcRun.findOneAndUpdate(f, { $set: { status: "RUNNING", lease: { owner, until: new Date(now.getTime() + LEASE_MS()) }, heartbeatAt: now }, $inc: { attempts: 1 } }, { sort: { queuedAt: 1, runSeq: 1 }, new: true }).lean();
}

async function heartbeat(runId: string, owner: string) {
  const now = new Date();
  const r = await DpmsCalcRun.findOneAndUpdate({ tenant: tenant(), runId, status: "RUNNING", "lease.owner": owner }, { $set: { "lease.until": new Date(now.getTime() + LEASE_MS()), heartbeatAt: now } }, { new: true }).select("cancelRequested").lean();
  if (!r) throw new LeaseLost(`Lost the lease on ${runId}`);
  return r.cancelRequested;
}

async function finish(run: IDpmsCalcRun, owner: string, status: "COMPLETED" | "CANCELLED", skippedByReason: Record<string, number>) {
  const counts = await DpmsCalcResult.aggregate([{ $match: { tenant: tenant(), runId: run.runId } }, { $group: { _id: "$state", n: { $sum: 1 } } }]);
  const byState = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  const done = counts.reduce((a, c) => a + c.n, 0);
  const now = new Date();
  // The one update that makes every result of the run visible at once.
  const r = await DpmsCalcRun.updateOne(
    { tenant: tenant(), runId: run.runId, status: "RUNNING", "lease.owner": owner },
    { $set: { status, activeLock: null, lease: { owner: null, until: null }, finishedAt: now, ...(status === "COMPLETED" ? { completedAt: now } : {}), durationMs: now.getTime() - (run.startedAt ?? now).getTime(), progress: { total: run.entities.length, done, failed: byState.FAILED ?? 0, skipped: run.entities.length - done, byState, skippedByReason } } }
  );
  if (!r.modifiedCount) throw new LeaseLost(`Lost the lease on ${run.runId} before finishing`);
  await audit(null, status === "COMPLETED" ? "calc_run.completed" : "calc_run.cancelled", "calc_run", run.runId, { status: "RUNNING" }, { status, results: done, byState, skipped: run.entities.length - done, attempts: run.attempts }, status === "CANCELLED" ? run.cancelReason : "", run.runId);
}

/** Processes one run to its end (or until it is cancelled, crashes or loses its lease). Returns the run id, or null if none was waiting. */
export async function processNext(opts: { owner?: string; runId?: string } = {}): Promise<string | null> {
  const owner = opts.owner ?? workerId();
  const claimed = await claim(owner, opts.runId);
  if (!claimed) return null;
  let run = claimed;
  try {
    if (run.attempts > run.maxAttempts) {
      await DpmsCalcRun.updateOne({ tenant: tenant(), runId: run.runId, "lease.owner": owner }, { $set: { status: "FAILED", activeLock: null, lease: { owner: null, until: null }, finishedAt: new Date(), error: run.error || `Stopped after ${run.maxAttempts} attempts` } });
      await audit(null, "calc_run.failed", "calc_run", run.runId, null, { attempts: run.attempts, error: run.error }, "Too many attempts", run.runId);
      return run.runId;
    }
    if (!run.startedAt) await DpmsCalcRun.updateOne({ tenant: tenant(), runId: run.runId, "lease.owner": owner }, { $set: { startedAt: new Date() } });
    run = { ...run, startedAt: run.startedAt ?? new Date() };
    await audit(null, run.attempts > 1 ? "calc_run.resumed" : "calc_run.started", "calc_run", run.runId, null, { attempt: run.attempts, worker: owner }, "", run.runId);

    // The organization is frozen once per run, on its first attempt; a resumed run reads the same snapshot.
    if (!run.orgSnapshotId) {
      // No snapshot chosen: freeze a new one. It has no evidence, so its results stay monitoring-only (Task 07 A5).
      const snap = await takeOrgSnapshot(null, { from: run.periodFrom, to: run.periodTo }, `Calculation ${run.runId}`);
      await DpmsCalcRun.updateOne({ tenant: tenant(), runId: run.runId, orgSnapshotId: null }, { $set: { orgSnapshotId: snap.snapshotId } });
      run = { ...run, orgSnapshotId: (await DpmsCalcRun.findOne({ tenant: tenant(), runId: run.runId }).select("orgSnapshotId").lean())!.orgSnapshotId };
    }
    const snap = await loadOrgSnapshot(run.orgSnapshotId!);
    const rejected = snap.header.status !== "VALIDATED";
    const rc = newRunContext(run, rejected ? null : snap, rejected ? snap.header.problems : [], await globalBlockers(snap.header.warnings, run.orgSnapshotId));

    // Task 07 A4: authorize again now, before anything is calculated (grants may have been revoked or expired).
    const auth = await revalidateRun(run);
    if (auth.dropped.length) await audit(null, "calc_run.authorization_reduced", "calc_run", run.runId, { entities: run.entities.length }, { allowed: auth.ok.length, dropped: auth.dropped.length }, auth.reason, run.runId);
    if (!auth.ok.length) {
      await DpmsCalcRun.updateOne({ tenant: tenant(), runId: run.runId, "lease.owner": owner }, { $set: { cancelRequested: true, cancelReason: auth.reason, cancelledByEmail: "authorization check" } });
      await finish({ ...run, cancelReason: auth.reason }, owner, "CANCELLED", { [auth.reason]: run.entities.length });
      return run.runId;
    }
    const allowedNow = new Set(auth.ok);
    const done = new Set((await DpmsCalcResult.distinct("entity", { tenant: tenant(), runId: run.runId })).map(String));
    const todo = run.entities.map(String).filter((e) => !done.has(e) && allowedNow.has(e));
    const skippedByReason: Record<string, number> = auth.dropped.length ? { [auth.reason]: auth.dropped.length } : {};
    const size = run.level === "EMPLOYEE" ? CHUNK() : Math.max(1, Math.floor(CHUNK() / 10));
    let chunks = 0;
    for (let i = 0; i < todo.length; i += size) {
      if (await heartbeat(run.runId, owner)) { await finish(run, owner, "CANCELLED", skippedByReason); return run.runId; }
      const ids = todo.slice(i, i + size);
      const outcomes = run.level === "EMPLOYEE" ? await calculateEmployees(rc, ids, { failOn: failEntity }) : await calculateUnits(rc, ids);
      const docs: (CalcDraft & { tenant: string })[] = [];
      for (const o of outcomes) {
        if ("skipped" in o.outcome) skippedByReason[o.outcome.skipped] = (skippedByReason[o.outcome.skipped] ?? 0) + 1;
        else docs.push({ ...o.outcome.result, tenant: tenant() });
      }
      if (docs.length) {
        try { await DpmsCalcResult.insertMany(docs, { ordered: false }); }
        catch (e) { if ((e as { code?: number }).code !== 11000 && !(e as { writeErrors?: unknown[] }).writeErrors) throw e; }
      }
      await DpmsCalcRun.updateOne({ tenant: tenant(), runId: run.runId, "lease.owner": owner }, { $inc: { "progress.done": docs.length, "progress.failed": docs.filter((d) => d.state === "FAILED").length }, $set: { "progress.skippedByReason": skippedByReason } });
      chunks++;
      if (crashAfterChunks !== null && chunks >= crashAfterChunks) { crashAfterChunks = null; throw new SimulatedCrash(`Simulated crash of ${owner} after ${chunks} chunk(s)`); }
    }
    if (await heartbeat(run.runId, owner)) { await finish(run, owner, "CANCELLED", skippedByReason); return run.runId; }
    await finish(run, owner, "COMPLETED", skippedByReason);
    return run.runId;
  } catch (e) {
    if (e instanceof SimulatedCrash || e instanceof LeaseLost) throw e;
    const message = (e as Error).message ?? String(e);
    const again = run.attempts < run.maxAttempts;
    await DpmsCalcRun.updateOne({ tenant: tenant(), runId: run.runId, "lease.owner": owner }, { $set: again ? { status: "QUEUED", lease: { owner: null, until: null }, error: message } : { status: "FAILED", activeLock: null, lease: { owner: null, until: null }, error: message, finishedAt: new Date() } });
    await audit(null, again ? "calc_run.requeued" : "calc_run.failed", "calc_run", run.runId, null, { attempt: run.attempts, error: message }, "", run.runId);
    return run.runId;
  }
}

/** Runs whose worker died: their lease has expired. The next claim picks them up; this reports them. */
export async function staleRuns(now = new Date()) {
  return DpmsCalcRun.find({ tenant: tenant(), status: "RUNNING", "lease.until": { $lt: now } }).select("runId attempts lease heartbeatAt").lean();
}

/* ── Scheduler ────────────────────────────────────────────────────────────── */

const localParts = (d: Date, tz: string) => {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false, weekday: "short" }).formatToParts(d);
  const g = (t: string) => f.find((p) => p.type === t)?.value ?? "";
  return { day: `${g("year")}-${g("month")}-${g("day")}`, hour: Number(g("hour")) % 24, weekday: g("weekday"), dom: Number(g("day")) };
};

/**
 * Queues the runs of the enabled schedules that are due at `now`. Each run carries an idempotency key of its
 * schedule, period and day, so a tick repeated (or run by two processes) never queues a run twice.
 */
export async function schedulerTick(now = new Date(), opts: { force?: boolean } = {}) {
  if (process.env.DPMS_CALC_SCHEDULER !== "on" && !opts.force) return { queued: [] as string[], note: "The scheduler is off in this environment" };
  const queued: string[] = [];
  for (const s of await DpmsCalcSchedule.find({ tenant: tenant(), enabled: true }).lean()) {
    const t = localParts(now, s.timeZone);
    const due = t.hour >= s.atHour && (s.frequency === "DAILY" || (s.frequency === "WEEKLY" && t.weekday === "Mon") || (s.frequency === "MONTHLY" && t.dom === 1));
    if (!due) continue;
    // A period-end schedule calculates the period that just ended; a live one the period in progress.
    const anchor = s.mode === "PERIOD_END" ? new Date(new Date(`${t.day}T12:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10) : t.day;
    const period = await runPeriod({ periodType: s.periodType, date: anchor, mode: s.mode }, now);
    const key = `${s.scheduleId}:${period.key}:${t.day}`;
    try {
      const r = await createRun(null, { kind: "SCHEDULED", mode: s.mode, level: s.level, periodType: s.periodType, date: anchor, company: s.scope?.company ?? undefined, department: s.scope?.department ?? undefined, idempotencyKey: key, reason: `Schedule ${s.name}`, scheduleId: s.scheduleId }, { email: `schedule ${s.scheduleId}` });
      if (!r.replayed) {
        queued.push(r.run.runId);
        await DpmsCalcSchedule.updateOne({ tenant: tenant(), scheduleId: s.scheduleId }, { $set: { lastRunAt: now, lastRunId: r.run.runId, lastPeriodKey: period.key } });
      }
    } catch (e) {
      await audit(null, "calc_schedule.skipped", "calc_schedule", s.scheduleId, null, { error: (e as Error).message }, "", s.scheduleId);
    }
  }
  return { queued, note: "" };
}

let timers: ReturnType<typeof setInterval>[] = [];
/** Starts the worker and the scheduler where the environment switches them on. Neither is on by default. */
export function startCalcWorker() {
  if (process.env.DPMS_CALC_WORKER === "on") {
    let busy = false;
    timers.push(setInterval(async () => {
      if (busy) return;
      busy = true;
      try { while (await processNext()) { /* drain the queue */ } } catch (e) { console.error("[dpms calc] worker:", (e as Error).message); } finally { busy = false; }
    }, Number(process.env.DPMS_CALC_POLL_MS ?? 15_000)));
  }
  if (process.env.DPMS_CALC_SCHEDULER === "on") {
    timers.push(setInterval(() => { schedulerTick().catch((e) => console.error("[dpms calc] scheduler:", (e as Error).message)); }, 60_000));
  }
}
export function stopCalcWorker() { timers.forEach(clearInterval); timers = []; }
