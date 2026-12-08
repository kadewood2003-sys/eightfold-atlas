/**
 * Stable entity ID utilities for Eightfold Atlas V2.
 * IDs remain immutable through realization, editing, and Editor <-> Campaign exchange.
 */

let monotonicCounter = 1;

export function createId(prefix = 'ent', rng = null) {
  const cleanPrefix = String(prefix || 'ent')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 12) || 'ent';
  if (rng && typeof rng.nextInt === 'function') {
    const a = rng.nextInt(0, 0xffffff).toString(36).padStart(5, '0');
    const b = rng.nextInt(0, 0xffffff).toString(36).padStart(5, '0');
    return `${cleanPrefix}_${a}${b}`;
  }
  const timePart = Date.now().toString(36).slice(-5);
  const seqPart = (monotonicCounter++).toString(36).padStart(3, '0');
  const randPart = Math.floor(Math.random() * 1679616)
    .toString(36)
    .padStart(4, '0');
  return `${cleanPrefix}_${timePart}${seqPart}${randPart}`;
}

export function isValidId(value) {
  return typeof value === 'string' && /^[a-z0-9_][a-z0-9_-]{2,63}$/i.test(value);
}
