/**
 * DPMS Task 04A: normalization, the one place values, money, days and organization are made comparable.
 *
 * Exact arithmetic: decimals are strings and money is integer minor units (BigInt in the arithmetic), so nothing
 * passes through a float. A value that is missing stays missing: nothing here turns null into 0.
 *
 * Currency: a rate says how many units of the reporting currency one unit of a currency is worth (basePerUnit), and
 * converting to the reporting currency always multiplies by it. That single direction, written down and tested, is
 * what the discovery found broken elsewhere (the finance analysis multiplies a rate that means the opposite).
 */
import { localDate } from "../policy/periods.js";

const httpError = (message: string, statusCode = 422) => Object.assign(new Error(message), { statusCode });

/* ── Decimals ─────────────────────────────────────────────────────────────── */

/**
 * A number or numeric string as a canonical decimal string ("-12.5", "0", "1000.25"), or null if it isn't one.
 * Exponent notation is expanded; NaN, Infinity, empty strings and words are not numbers.
 */
export function canonicalDecimal(input: unknown): string | null {
  let s: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    s = String(input);
  } else if (typeof input === "string") {
    s = input.trim().replace(/,/g, "");
    if (!s) return null;
  } else return null;
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m || (!m[2] && !m[3])) return null;
  const sign = m[1] === "-" ? "-" : "";
  let int = m[2] || "0";
  let frac = m[3] || "";
  const exp = m[4] ? Number(m[4]) : 0;
  if (Math.abs(exp) > 40) return null;
  if (exp > 0) {
    frac = frac.padEnd(exp, "0");
    int += frac.slice(0, exp);
    frac = frac.slice(exp);
  } else if (exp < 0) {
    int = int.padStart(-exp + 1, "0");
    frac = int.slice(int.length + exp) + frac;
    int = int.slice(0, int.length + exp);
  }
  int = int.replace(/^0+(?=\d)/, "");
  frac = frac.replace(/0+$/, "");
  const out = frac ? `${int}.${frac}` : int;
  return out === "0" ? "0" : sign + out;
}

export const decimalPlaces = (d: string) => (d.includes(".") ? d.split(".")[1].length : 0);
export const isZero = (d: string) => /^-?0(\.0+)?$/.test(d);
export const isNegative = (d: string) => d.startsWith("-") && !isZero(d);

/** A decimal string scaled to an integer: ("12.345", 3) → 12345n. Refuses more places than the scale. */
export function scaled(d: string, places: number): bigint {
  if (decimalPlaces(d) > places) throw httpError(`${d} has more than ${places} decimal places`);
  const neg = d.startsWith("-");
  const [i, f = ""] = d.replace(/^-/, "").split(".");
  const v = BigInt(i + f.padEnd(places, "0"));
  return neg ? -v : v;
}

/** Compare two decimal strings: -1, 0 or 1. */
export function compareDecimal(a: string, b: string): number {
  const p = Math.max(decimalPlaces(a), decimalPlaces(b));
  const x = scaled(a, p), y = scaled(b, p);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Integer division of a/b rounded half away from zero. */
function divRound(a: bigint, b: bigint): bigint {
  const neg = (a < 0n) !== (b < 0n);
  const ua = a < 0n ? -a : a, ub = b < 0n ? -b : b;
  let q = ua / ub;
  if ((ua % ub) * 2n >= ub) q += 1n;
  return neg ? -q : q;
}

/** numerator / denominator as a decimal string with `places` places, rounded half away from zero. */
export function ratioDecimal(numerator: string, denominator: string, places = 6): string | null {
  if (isZero(denominator)) return null;
  const p = Math.max(decimalPlaces(numerator), decimalPlaces(denominator));
  const q = divRound(scaled(numerator, p) * 10n ** BigInt(places), scaled(denominator, p));
  return fromScaled(q, places);
}

/** An integer at a scale back to a decimal string: (12345n, 3) → "12.345". */
export function fromScaled(v: bigint, places: number): string {
  const neg = v < 0n;
  const digits = (neg ? -v : v).toString().padStart(places + 1, "0");
  const out = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  return canonicalDecimal((neg ? "-" : "") + out)!;
}

/* ── Money ────────────────────────────────────────────────────────────────── */

/** An amount in a currency's minor units: ("1200.50", exponent 2) → 120050. More precision than the currency has is refused. */
export function toMinorUnits(amount: string, exponent: number): number {
  const v = scaled(amount, exponent);
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < -BigInt(Number.MAX_SAFE_INTEGER)) throw httpError("The amount is too large");
  return Number(v);
}

/**
 * Converts minor units of a currency into minor units of the reporting currency:
 *   base = native × basePerUnit, adjusted for the two currencies' minor-unit exponents, rounded half away from zero.
 * Example: 1,000.00 INR (100000 minor) at 0.044 AED per INR → 44.00 AED (4400 minor).
 */
export function convertToBaseMinor(nativeMinor: number, nativeExponent: number, basePerUnit: string, baseExponent: number): number {
  const rp = decimalPlaces(basePerUnit);
  const rate = scaled(basePerUnit, rp);
  if (rate <= 0n) throw httpError("An exchange rate must be above zero");
  // native/10^ne units × rate/10^rp = base/10^be  →  base = native × rate × 10^be / 10^(ne+rp)
  const num = BigInt(nativeMinor) * rate * 10n ** BigInt(baseExponent);
  const den = 10n ** BigInt(nativeExponent + rp);
  return Number(divRound(num, den));
}

export const formatMinor = (minor: number, exponent: number) => fromScaled(BigInt(minor), exponent);

/** Money for people: every minor digit kept, thousands grouped: (12500050, 2) → "125,000.50". */
export function moneyText(minor: number, exponent: number): string {
  const neg = minor < 0;
  const digits = String(Math.abs(minor)).padStart(exponent + 1, "0");
  const int = digits.slice(0, digits.length - exponent).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${int}${exponent ? `.${digits.slice(-exponent)}` : ""}`;
}

/* ── Days and time zones ──────────────────────────────────────────────────── */

const pad = (n: number) => String(n).padStart(2, "0");

/** The calendar day an instant falls on in a time zone, YYYY-MM-DD. */
export function dayIn(at: Date, timeZone: string): string {
  const x = localDate(at.getTime(), timeZone);
  return `${x.y}-${pad(x.m)}-${pad(x.d)}`;
}

/** Day of the week of a YYYY-MM-DD (0 Sunday … 6 Saturday), with no time zone involved. */
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Whether a day is a working day for a weekend definition. */
export const isBusinessDay = (day: string, weekend: number[]) => !weekend.includes(weekday(day));

/** The first day of the month of a YYYY-MM-DD, and the last. */
export function monthBounds(day: string): { start: string; end: string } {
  const [y, m] = day.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(last)}` };
}

/** A valid IANA time zone? (Intl throws on an unknown one.) */
export function validTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}
