/**
 * The simulator's only source of randomness (docs/DESIGN.md section 12.2): mulberry32, plus small helpers built on it.
 * Nothing here reads the clock, the environment or Math.random.
 */

const TWO_32 = 4294967296;

/**
 * The canonical mulberry32 generator.
 * @param {number} seed an integer; it is taken modulo 2^32
 * @returns {() => number} a generator of numbers in [0, 1) on the 2^-32 grid
 */
export function mulberry32(seed) {
  if (typeof seed !== 'number' || !Number.isInteger(seed)) {
    throw new TypeError(`mulberry32 needs an integer seed, got ${String(seed)}`);
  }
  let state = seed | 0;
  return function next() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / TWO_32;
  };
}

/**
 * A 32-bit seed derived from any list of parts (FNV-1a over their text, then a final avalanche), so each purpose
 * and each day of a simulation gets its own independent mulberry32 stream from one seed.
 * @param {...(string | number)} parts
 * @returns {number} an unsigned 32-bit integer
 */
export function deriveSeed(...parts) {
  const text = parts.map(String).join('\u0000');
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * @typedef {{next(): number, chance(p: number): boolean, uniform(lo: number, hi: number): number,
 *   int(lo: number, hi: number): number, pick<T>(items: T[]): T}} RandomSource
 */

/**
 * Convenience draws over one mulberry32 stream.
 * @param {number} seed an integer
 * @returns {RandomSource}
 */
export function randomSource(seed) {
  const next = mulberry32(seed);
  return {
    next,
    chance(p) {
      return next() < p;
    },
    uniform(lo, hi) {
      return lo + (hi - lo) * next();
    },
    int(lo, hi) {
      return lo + Math.floor(next() * (hi - lo + 1));
    },
    pick(items) {
      if (items.length === 0) throw new RangeError('pick needs at least one item');
      return items[Math.floor(next() * items.length)];
    },
  };
}
