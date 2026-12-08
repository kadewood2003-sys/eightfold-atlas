/**
 * Deterministic seeded PRNG (Mulberry32 + FNV-1a string hash).
 */

export function hashString(input) {
  let h = 2166136261;
  const str = String(input ?? 'eightfold');
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function createRng(seed) {
  let state = typeof seed === 'number' ? seed >>> 0 : hashString(seed);
  if (state === 0) state = 0x6d2b79f5;

  function nextFloat() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  return {
    nextFloat,
    nextInt(min, max) {
      const lo = Math.ceil(min);
      const hi = Math.floor(max);
      return Math.floor(nextFloat() * (hi - lo + 1)) + lo;
    },
    pick(list) {
      if (!Array.isArray(list) || list.length === 0) return undefined;
      return list[Math.floor(nextFloat() * list.length)];
    },
  };
}
