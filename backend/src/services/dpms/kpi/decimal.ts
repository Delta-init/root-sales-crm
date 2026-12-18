/**
 * DPMS Task 05: exact decimal arithmetic for KPI formulas and scoring. A value is a BigInt coefficient and a scale
 * (value = n / 10^s), so addition, subtraction and multiplication are exact; division is carried to DIV_SCALE places
 * and rounded once, half away from zero. Strings in and out are the canonical decimals of Task 04 (normalize.ts),
 * so a figure read from the data engine enters a formula without ever passing through a float.
 */
import { canonicalDecimal } from "../data/normalize.js";

export interface Dec { n: bigint; s: number }
export const DIV_SCALE = 18;
const MAX_SCALE = 40;
const P10 = (k: number) => 10n ** BigInt(k);

const err = (message: string) => Object.assign(new Error(message), { statusCode: 422 });

export function dec(input: unknown): Dec {
  const c = canonicalDecimal(input);
  if (c === null) throw err(`"${String(input).slice(0, 40)}" isn't a number`);
  const neg = c.startsWith("-");
  const [i, f = ""] = c.replace(/^-/, "").split(".");
  const n = BigInt(i + f) * (neg ? -1n : 1n);
  return trim({ n, s: f.length });
}
export const tryDec = (input: unknown): Dec | null => { try { return dec(input); } catch { return null; } };

/** Drops trailing zeros of the fraction. */
function trim(d: Dec): Dec {
  let { n, s } = d;
  while (s > 0 && n % 10n === 0n) { n /= 10n; s--; }
  return { n, s };
}
const align = (a: Dec, b: Dec): [bigint, bigint, number] => {
  const s = Math.max(a.s, b.s);
  return [a.n * P10(s - a.s), b.n * P10(s - b.s), s];
};

export const ZERO: Dec = { n: 0n, s: 0 };
export const ONE: Dec = { n: 1n, s: 0 };
export const HUNDRED: Dec = { n: 100n, s: 0 };

export const add = (a: Dec, b: Dec): Dec => { const [x, y, s] = align(a, b); return trim({ n: x + y, s }); };
export const sub = (a: Dec, b: Dec): Dec => { const [x, y, s] = align(a, b); return trim({ n: x - y, s }); };
export function mul(a: Dec, b: Dec): Dec {
  const r = trim({ n: a.n * b.n, s: a.s + b.s });
  return r.s > MAX_SCALE ? round(r, MAX_SCALE, "HALF_UP") : r;
}
export const isZeroDec = (a: Dec) => a.n === 0n;
export const isNeg = (a: Dec) => a.n < 0n;
export const cmp = (a: Dec, b: Dec): number => { const [x, y] = align(a, b); return x < y ? -1 : x > y ? 1 : 0; };
export const min = (a: Dec, b: Dec) => (cmp(a, b) <= 0 ? a : b);
export const max = (a: Dec, b: Dec) => (cmp(a, b) >= 0 ? a : b);
export const neg = (a: Dec): Dec => ({ n: -a.n, s: a.s });

/** a / b to DIV_SCALE places, half away from zero. The caller decides what a zero divisor means (never zero). */
export function div(a: Dec, b: Dec, places = DIV_SCALE): Dec {
  if (b.n === 0n) throw err("Division by zero");
  // a/b = (a.n / 10^a.s) / (b.n / 10^b.s) = a.n * 10^(b.s - a.s) / b.n
  const shift = places + b.s - a.s;
  let num = a.n * (shift >= 0 ? P10(shift) : 1n);
  let den = b.n * (shift < 0 ? P10(-shift) : 1n);
  if (den < 0n) { num = -num; den = -den; }
  const q = num / den, r = num % den;
  const up = 2n * (r < 0n ? -r : r) >= den;
  return trim({ n: up ? q + (num < 0n ? -1n : 1n) : q, s: places });
}

export type Rounding = "HALF_UP" | "HALF_EVEN" | "FLOOR" | "CEIL";
/** Rounds to a number of places. HALF_UP is half away from zero; FLOOR and CEIL are toward −∞ and +∞. */
export function round(a: Dec, places: number, mode: Rounding): Dec {
  if (a.s <= places) return a;
  const f = P10(a.s - places);
  let q = a.n / f;
  const r = a.n % f;
  if (r !== 0n) {
    const twice = 2n * (r < 0n ? -r : r);
    const positive = a.n > 0n;
    if (mode === "FLOOR") { if (!positive) q -= 1n; }
    else if (mode === "CEIL") { if (positive) q += 1n; }
    else if (mode === "HALF_UP") { if (twice >= f) q += positive ? 1n : -1n; }
    else if (twice > f || (twice === f && (q < 0n ? -q : q) % 2n === 1n)) q += positive ? 1n : -1n;
  }
  return trim({ n: q, s: places });
}

export function str(a: Dec): string {
  const neg = a.n < 0n;
  const digits = (neg ? -a.n : a.n).toString().padStart(a.s + 1, "0");
  const int = digits.slice(0, digits.length - a.s), frac = digits.slice(digits.length - a.s);
  const out = frac ? `${int}.${frac}` : int;
  return out === "0" ? "0" : (neg ? "-" : "") + out;
}
/** Fixed places for display ("12.50"). */
export function fixed(a: Dec, places: number, mode: Rounding = "HALF_UP"): string {
  const r = round(a, places, mode);
  const s = str(r);
  if (places === 0) return s;
  const [i, f = ""] = s.split(".");
  return `${i}.${f.padEnd(places, "0")}`;
}
