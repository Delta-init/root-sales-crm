/**
 * DPMS Task 04B (A3, A6): atomic visibility by commit sequence.
 *
 * A READY batch is committed in three steps:
 *  1. It takes the next commit sequence N (one atomic counter update).
 *  2. Its rows are materialised: each staged row gets commitSeq N; the row it replaces gets supersededAtSeq N. Rows
 *     are never deleted or changed otherwise.
 *  3. The watermark (visibleSeq) moves to N — one atomic update — once every commit up to N is materialised.
 *
 * A reader at sequence S sees exactly: commitSeq <= S, and supersededAtSeq empty or > S. Before step 3, nothing of
 * batch N is visible and everything it replaces still is; after it, all of it is. An interruption anywhere leaves the
 * watermark where it was; recoverCommits() finishes the work, idempotently, in sequence order.
 *
 * The same rule is the snapshot contract for published scorecards (A6): a scorecard records the S it read at; reading
 * at S again returns the same rows forever, whatever is corrected later (corrections commit at higher sequences).
 */
import mongoose from "mongoose";
import { DpmsCollectionBatch, DpmsCommitState, DpmsDataSource, DpmsMappingLock, DpmsObservation } from "../../../models/dpms/dataModels.js";
import { tenant } from "./common.js";

const MATERIALIZER_LOCK = () => `commit-materializer:${tenant()}`;

async function commitState() {
  await DpmsCommitState.updateOne({ tenant: tenant() }, { $setOnInsert: { tenant: tenant(), lastSeq: 0, visibleSeq: 0, claims: [], updatedAt: new Date() } }, { upsert: true });
  return (await DpmsCommitState.findOne({ tenant: tenant() }).lean())!;
}

/** The sequence official readers use now. */
export async function visibleSeq(): Promise<number> {
  return (await commitState()).visibleSeq;
}

/** The filter for rows visible at a sequence. */
export const visibleAt = (seq: number) => ({ commitSeq: { $ne: null, $lte: seq }, $or: [{ supersededAtSeq: null }, { supersededAtSeq: { $gt: seq } }] });

/** For the checks only: stop materialisation after this many rows, as a crash would. */
let crashAfter: number | null = null;
export function simulateCrashAfterRows(n: number | null) {
  if (process.env.NODE_ENV !== "test") throw new Error("Only the checks can simulate a crash");
  crashAfter = n;
}

/** Step 1: the batch's commit sequence (assigned once; a retry keeps the same one). */
async function assignSeq(batchId: mongoose.Types.ObjectId): Promise<number> {
  const b = (await DpmsCollectionBatch.findById(batchId).select("commitSeq").lean())!;
  if (b.commitSeq != null) return b.commitSeq;
  await commitState();
  // The number and its claim in one atomic update: whatever happens next, the watermark knows whose number it is.
  const st = (await DpmsCommitState.findOneAndUpdate({ tenant: tenant() }, [
    { $set: { lastSeq: { $add: ["$lastSeq", 1] }, updatedAt: "$$NOW" } },
    { $set: { claims: { $concatArrays: [{ $ifNull: ["$claims", []] }, [{ seq: "$lastSeq", batch: batchId }]] } } },
  ], { new: true }).lean())!;
  return stampClaim(st.lastSeq, batchId);
}

/** Writes a claimed number onto its batch; if the batch already has another, the claimed number is left unused. */
async function stampClaim(seq: number, batchId: mongoose.Types.ObjectId): Promise<number> {
  await DpmsCollectionBatch.updateOne({ _id: batchId, commitSeq: null }, { $set: { commitSeq: seq, committedAt: new Date() } });
  return (await DpmsCollectionBatch.findById(batchId).select("commitSeq").lean())!.commitSeq!;
}

/**
 * Step 2, idempotent. Each staged row replaces the latest committed row of its record; a row collected before that
 * one (a slow verification overtaken by a later collection) is committed already superseded, so it never shows.
 */
async function materialize(batchId: mongoose.Types.ObjectId, seq: number) {
  let done = 0;
  const cursor = DpmsObservation.find({ tenant: tenant(), batch: batchId, state: "STAGED" }).select("source metric sourceRecordId collectedAt").lean().cursor({ batchSize: 1000 });
  let chunk: { _id: mongoose.Types.ObjectId; source: mongoose.Types.ObjectId; metric: string; sourceRecordId: string; collectedAt: Date }[] = [];
  const flush = async () => {
    if (!chunk.length) return;
    const priors = await DpmsObservation.find({
      tenant: tenant(), source: chunk[0].source, state: "COMMITTED", supersededAtSeq: null, commitSeq: { $lt: seq },
      sourceRecordId: { $in: [...new Set(chunk.map((c) => c.sourceRecordId))] },
    }).select("metric sourceRecordId collectedAt").lean();
    const prior = new Map(priors.map((p) => [`${p.metric}|${p.sourceRecordId}`, p]));
    const ops: mongoose.AnyBulkWriteOperation[] = [];
    for (const row of chunk) {
      const p = prior.get(`${row.metric}|${row.sourceRecordId}`);
      if (p && p.collectedAt > row.collectedAt) {
        ops.push({ updateOne: { filter: { _id: row._id, state: "STAGED" }, update: { $set: { state: "COMMITTED", commitSeq: seq, supersededAtSeq: seq, supersededBy: p._id, supersededAt: new Date() } } } });
        continue;
      }
      if (p) ops.push({ updateOne: { filter: { _id: p._id, supersededAtSeq: null }, update: { $set: { supersededAtSeq: seq, supersededBy: row._id, supersededAt: new Date() } } } });
      ops.push({ updateOne: { filter: { _id: row._id, state: "STAGED" }, update: { $set: { state: "COMMITTED", commitSeq: seq } } } });
    }
    if (crashAfter === null) {
      if (ops.length) await DpmsObservation.bulkWrite(ops, { ordered: true });
    } else {
      for (const op of ops) {
        await DpmsObservation.bulkWrite([op], { ordered: true });
        done++;
        if (crashAfter !== null && done >= crashAfter) { crashAfter = null; throw new Error("Simulated crash during promotion"); }
      }
    }
    chunk = [];
  };
  for await (const row of cursor) {
    chunk.push(row as never);
    if (chunk.length >= 1000) await flush();
  }
  await flush();
  await DpmsCollectionBatch.updateOne({ _id: batchId }, { $set: { promotedAt: new Date() } });
}

/** Step 3: move the watermark over every consecutive materialised commit. */
async function advance() {
  for (;;) {
    const st = await commitState();
    if (st.visibleSeq >= st.lastSeq) {
      if ((st.claims ?? []).some((c) => c.seq <= st.visibleSeq)) await DpmsCommitState.updateOne({ tenant: tenant() }, { $pull: { claims: { seq: { $lte: st.visibleSeq } } } });
      return;
    }
    const next = st.visibleSeq + 1;
    let b = await DpmsCollectionBatch.findOne({ tenant: tenant(), commitSeq: next }).select("promotedAt source cursorCandidate").lean();
    if (!b) {
      // Not stamped yet: the claim says whose number it is. Stamp it now (an interrupted assignSeq), unless the batch
      // already holds another number (two commits raced) — then this one is unused and is passed over.
      const claim = (st.claims ?? []).find((c) => c.seq === next);
      if (!claim) return; // can't happen with claims written atomically; stop rather than guess
      const stamped = await stampClaim(next, claim.batch);
      if (stamped !== next) {
        await DpmsCommitState.updateOne({ tenant: tenant(), visibleSeq: st.visibleSeq }, { $set: { visibleSeq: next, updatedAt: new Date() }, $pull: { claims: { seq: { $lte: next } } } });
        continue;
      }
      b = await DpmsCollectionBatch.findOne({ tenant: tenant(), commitSeq: next }).select("promotedAt source cursorCandidate").lean();
      if (!b) return;
    }
    if (!b.promotedAt) return;
    const r = await DpmsCommitState.updateOne({ tenant: tenant(), visibleSeq: st.visibleSeq }, { $set: { visibleSeq: next, updatedAt: new Date() }, $pull: { claims: { seq: { $lte: next } } } });
    if (!r.modifiedCount) continue;
    // A4: incremental collection resumes after what has been committed — never after something that didn't count.
    if (b.cursorCandidate) {
      await DpmsDataSource.updateOne({ _id: b.source, $or: [{ "cursor.since": null }, { "cursor.since": { $lt: b.cursorCandidate } }] }, { $set: { "cursor.since": b.cursorCandidate } });
    }
  }
}

async function withMaterializer<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    await DpmsMappingLock.create({ _id: MATERIALIZER_LOCK(), createdAt: new Date() });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) return null; // another process is materialising; recovery picks this up
    throw e;
  }
  try { return await fn(); } finally { await DpmsMappingLock.collection.deleteOne({ _id: MATERIALIZER_LOCK() } as never); }
}

/** Finishes every committed-but-unmaterialised batch, in sequence order, then moves the watermark. Idempotent. */
export async function recoverCommits(): Promise<number> {
  const r = await withMaterializer(async () => {
    let n = 0;
    // advance() may stamp a claimed batch it finds unstamped; that batch is then materialised on the next round.
    for (let round = 0; round < 3; round++) {
      const todo = await DpmsCollectionBatch.find({ tenant: tenant(), commitSeq: { $ne: null }, promotedAt: null }).sort({ commitSeq: 1 }).select("_id commitSeq").lean();
      for (const b of todo) { await materialize(b._id, b.commitSeq!); n++; }
      await advance();
      if (!todo.length) break;
    }
    return n;
  });
  return r ?? 0;
}

/** Commits a READY batch: sequence, materialisation (after any earlier unfinished ones), watermark. */
export async function commitBatch(batchId: mongoose.Types.ObjectId) {
  await assignSeq(batchId);
  await recoverCommits();
}

/**
 * Task 04A stored visibility as row states (CURRENT, SUPERSEDED). Gives each promoted 04A batch a commit sequence in
 * the order it was promoted, turns its rows into COMMITTED with the matching sequences, and opens the watermark over
 * them. Idempotent: rows already moved are left alone.
 */
export async function migrateLegacyObservations(): Promise<{ batches: number; rows: number }> {
  const legacy = await DpmsCollectionBatch.find({ tenant: tenant(), readiness: "READY", commitSeq: null, promotedAt: { $ne: null } }).sort({ promotedAt: 1 }).select("_id").lean();
  for (const b of legacy) await assignSeq(b._id);
  const seqOf = new Map((await DpmsCollectionBatch.find({ tenant: tenant(), commitSeq: { $ne: null } }).select("commitSeq").lean()).map((b) => [String(b._id), b.commitSeq!]));
  let rows = 0;
  const raw = DpmsObservation.collection;
  for await (const o of DpmsObservation.find({ tenant: tenant(), state: { $in: ["CURRENT", "SUPERSEDED"] } }).select("batch state supersededBy").lean().cursor()) {
    const seq = seqOf.get(String(o.batch));
    if (seq == null) continue;
    let supersededAtSeq: number | null = null;
    if (o.state === "SUPERSEDED") {
      const by = o.supersededBy ? await DpmsObservation.findById(o.supersededBy).select("batch").lean() : null;
      supersededAtSeq = (by && seqOf.get(String(by.batch))) ?? seq;
    }
    await raw.updateOne({ _id: o._id }, { $set: { state: "COMMITTED", commitSeq: seq, supersededAtSeq } });
    rows++;
  }
  if (legacy.length) {
    const st = await commitState();
    await DpmsCommitState.updateOne({ tenant: tenant() }, { $set: { visibleSeq: st.lastSeq, updatedAt: new Date() }, $pull: { claims: { seq: { $lte: st.lastSeq } } } });
  }
  return { batches: legacy.length, rows };
}
