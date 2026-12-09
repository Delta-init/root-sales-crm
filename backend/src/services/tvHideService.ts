import { TvHidden, TV_HIDE_SCREENS, type TvHideScreen } from "../models/TvHidden.js";
import type { CrmCode } from "./salesTvService.js";

/*
 * The Sales TV's and Manager TV's hide lists (models/TvHidden.ts). Every TV screen asks every few seconds, so the
 * lists are read from the database at most every 30 s — and at once after a change made here.
 */
const CRMS = ["delta", "draw", "remote"] as const;
const KEEP_MS = 30_000;
type HideIds = Partial<Record<CrmCode, Set<string>>>;
const cache = new Map<TvHideScreen, { at: number; ids: HideIds }>();

export const isTvHideScreen = (v: unknown): v is TvHideScreen => (TV_HIDE_SCREENS as readonly unknown[]).includes(v);

/** Who is hidden on a screen, by CRM: CRM user ids. Unreadable → nobody (the TV still shows). */
export async function hiddenIdsFor(screen: TvHideScreen): Promise<HideIds> {
  const had = cache.get(screen);
  if (had && Date.now() - had.at < KEEP_MS) return had.ids;
  try {
    const rows = await TvHidden.find({ screen }).select("crm personId").lean();
    const ids: HideIds = {};
    for (const r of rows) (ids[r.crm] ??= new Set()).add(r.personId);
    cache.set(screen, { at: Date.now(), ids });
    return ids;
  } catch {
    return had?.ids ?? {};
  }
}

export async function hiddenList(screen: TvHideScreen) {
  const rows = await TvHidden.find({ screen }).sort({ crm: 1, name: 1 }).lean();
  return rows.map((r) => ({ crm: r.crm, id: r.personId, name: r.name, hiddenBy: r.hiddenBy, at: r.createdAt }));
}

export interface HideItem { crm: CrmCode; id: string; name: string }

/** Cleans what a page sent: known CRMs, an id, each person once. Null when it isn't a list. */
export function cleanItems(v: unknown): HideItem[] | null {
  if (!Array.isArray(v) || v.length > 500) return null;
  const out = new Map<string, HideItem>();
  for (const x of v) {
    const o = (x ?? {}) as Record<string, unknown>;
    const crm = o.crm, id = typeof o.id === "string" ? o.id.trim() : "";
    if (!(CRMS as readonly unknown[]).includes(crm) || !id || id.length > 64) return null;
    out.set(`${crm}:${id}`, { crm: crm as CrmCode, id, name: typeof o.name === "string" ? o.name.trim().slice(0, 200) : "" });
  }
  return [...out.values()];
}

/** The screen's list becomes `items`: the ones gone are shown again, the new ones hidden. What changed, for the log. */
export async function setHidden(screen: TvHideScreen, items: HideItem[], by: string) {
  const before = await TvHidden.find({ screen }).lean();
  const key = (crm: string, id: string) => `${crm}:${id}`;
  const want = new Map(items.map((i) => [key(i.crm, i.id), i]));
  const gone = before.filter((r) => !want.has(key(r.crm, r.personId)));
  const had = new Set(before.map((r) => key(r.crm, r.personId)));
  const added = items.filter((i) => !had.has(key(i.crm, i.id)));
  if (gone.length) await TvHidden.deleteMany({ _id: { $in: gone.map((r) => r._id) } });
  for (const i of added) {
    await TvHidden.updateOne({ screen, crm: i.crm, personId: i.id }, { $setOnInsert: { name: i.name, hiddenBy: by } }, { upsert: true });
  }
  cache.delete(screen);
  return { added: added.map((i) => i.name || i.id), shown: gone.map((r) => r.name || r.personId) };
}

/** For the check script. */
export function resetTvHideForTests(): void { cache.clear(); }
