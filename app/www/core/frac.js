// Exact decimal arithmetic for money and weights. JavaScript numbers are binary
// floats (0.1 + 0.2 != 0.3), so every amount is a fraction of two BigInts and is
// rounded once, half up, to the paisa or rupee: the same results as Python's
// Decimal in mandimate/billing.py.

const gcd = (a, b) => {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a;
};

export class Frac {
  constructor(n, d = 1n) {
    if (d === 0n) throw new RangeError("division by zero");
    if (d < 0n) [n, d] = [-n, -d];
    const g = gcd(n, d) || 1n;
    this.n = n / g;
    this.d = d / g;
  }

  static of(value) {
    if (value instanceof Frac) return value;
    if (typeof value === "bigint") return new Frac(value);
    const text = String(value).trim();
    const m = /^(-?)(\d*)(?:\.(\d+))?$/.exec(text);
    if (!m || (m[2] === "" && m[3] === undefined)) throw new RangeError(`not a decimal: ${text}`);
    const frac = m[3] || "";
    const n = BigInt((m[2] || "0") + frac) * (m[1] ? -1n : 1n);
    return new Frac(n, 10n ** BigInt(frac.length));
  }

  add(o) { o = Frac.of(o); return new Frac(this.n * o.d + o.n * this.d, this.d * o.d); }
  sub(o) { o = Frac.of(o); return new Frac(this.n * o.d - o.n * this.d, this.d * o.d); }
  mul(o) { o = Frac.of(o); return new Frac(this.n * o.n, this.d * o.d); }
  div(o) { o = Frac.of(o); return new Frac(this.n * o.d, this.d * o.n); }
  cmp(o) { o = Frac.of(o); const l = this.n * o.d, r = o.n * this.d; return l < r ? -1 : l > r ? 1 : 0; }
  eq(o) { return this.cmp(o) === 0; }
  lt(o) { return this.cmp(o) < 0; }
  gt(o) { return this.cmp(o) > 0; }
  lte(o) { return this.cmp(o) <= 0; }
  gte(o) { return this.cmp(o) >= 0; }
  isZero() { return this.n === 0n; }
  isNeg() { return this.n < 0n; }

  /** Round half up (away from zero on .5, like Decimal ROUND_HALF_UP) to `places`. */
  round(places = 2) {
    const scale = 10n ** BigInt(places);
    const neg = this.n < 0n;
    const num = (neg ? -this.n : this.n) * scale;
    let q = num / this.d;
    if ((num % this.d) * 2n >= this.d) q += 1n;
    return new Frac(neg ? -q : q, scale);
  }

  /** Exact decimal text when the fraction terminates, e.g. "1.25", "40". */
  toString() {
    let d = this.d, twos = 0, fives = 0;
    while (d % 2n === 0n) { d /= 2n; twos++; }
    while (d % 5n === 0n) { d /= 5n; fives++; }
    if (d !== 1n) return this.round(6).toString(); // non-terminating: 6 places
    const places = Math.max(twos, fives);
    const scaled = (this.n * 10n ** BigInt(places)) / this.d;
    const neg = scaled < 0n;
    let digits = (neg ? -scaled : scaled).toString().padStart(places + 1, "0");
    let text = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
    if (text.includes(".")) text = text.replace(/0+$/, "").replace(/\.$/, "");
    return (neg ? "-" : "") + text;
  }
}

export const F = (v) => Frac.of(v);
export const ZERO = F(0);
export const ONE = F(1);
