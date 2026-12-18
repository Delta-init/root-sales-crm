/**
 * DPMS Task 06 correction A1: which assignment rules a reader sees "as known" at an instant.
 *
 * A rule written on its own is visible from its activeFrom. A rule written by a bulk batch is visible only when its
 * batch was COMMITTED at or before the instant: one document decides for every row of the batch, so a reader (the
 * resolver, coverage, the calculation engine) never sees part of a batch, and never sees an interrupted one.
 */
import { DpmsAssignmentBatch } from "../../../models/dpms/scorecardModels.js";
import { tenant } from "../data/common.js";

const notClosed = (k: Date) => ({ $or: [{ inactiveFrom: null }, { inactiveFrom: { $gt: k } }] });

/** The batches committed at or before `k`. */
export async function committedBatches(k: Date): Promise<string[]> {
  return (await DpmsAssignmentBatch.find({ tenant: tenant(), status: "COMMITTED", committedAt: { $ne: null, $lte: k } }).select("bulkId").lean()).map((b) => b.bulkId);
}

/** A filter for the rules known at `k`: single rules by their own dates, batched ones by their batch's commit. */
export async function knownRules(k: Date): Promise<Record<string, unknown>> {
  const committed = await committedBatches(k);
  return {
    $or: [
      { batched: { $ne: true }, activeFrom: { $ne: null, $lte: k }, $and: [notClosed(k)] },
      // A committed batch's auto-active rows are visible even before they are stamped (a crash after the commit);
      // its rows awaiting approval become visible only when approved (they then carry their own activeFrom).
      { batched: true, bulkId: { $in: committed }, $and: [notClosed(k), { $or: [{ activeFrom: { $ne: null, $lte: k } }, { activeFrom: null, status: "ACTIVE" }] }] },
    ],
  };
}
