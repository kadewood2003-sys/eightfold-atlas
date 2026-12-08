/**
 * Hierarchical 2D local-coordinate and shared parent-child transform utilities.
 * Supports World -> Landmass -> Settlement -> Site/Building -> Floor/Room chains.
 */

export function createTransform({
  parentId = null,
  anchorType = 'world',
  x = 0,
  y = 0,
  rotation = 0,
  scale = 1,
  bounds = { width: 0, height: 0 },
} = {}) {
  return {
    parentId,
    anchorType,
    x: Number(x) || 0,
    y: Number(y) || 0,
    rotation: Number(rotation) || 0,
    scale: Number(scale) > 0 ? Number(scale) : 1,
    bounds: {
      width: Number(bounds?.width) || 0,
      height: Number(bounds?.height) || 0,
    },
  };
}

/**
 * Transform a local point (lx, ly) using a single transform (scale -> rotate -> translate).
 */
export function applyTransformPoint(transform, lx, ly) {
  const s = transform.scale > 0 ? transform.scale : 1;
  const rad = ((transform.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sx = lx * s;
  const sy = ly * s;
  return {
    x: transform.x + sx * cos - sy * sin,
    y: transform.y + sx * sin + sy * cos,
  };
}

/**
 * Inverse transform from parent coordinates into local coordinates.
 */
export function invertTransformPoint(transform, px, py) {
  const s = transform.scale > 0 ? transform.scale : 1;
  const rad = -((transform.rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = px - transform.x;
  const dy = py - transform.y;
  return {
    x: (dx * cos - dy * sin) / s,
    y: (dx * sin + dy * cos) / s,
  };
}

/**
 * Build a lookup map of id -> entity from the canonical world object.
 */
export function buildEntityIndex(world) {
  const map = new Map();
  if (!world) return map;
  const collections = [
    world.landmasses,
    world.territories,
    world.routes,
    world.settlements,
    world.sites,
    world.furnishings,
    world.containers,
    world.actors,
    world.statBlocks,
    world.loreNotes,
  ];
  for (const list of collections) {
    if (!Array.isArray(list)) continue;
    for (const entity of list) {
      if (entity && entity.id) {
        map.set(entity.id, entity);
      }
    }
  }
  return map;
}

/**
 * Walk parentId chain (with cycle guard) from root-most ancestor down to target entity.
 */
export function getTransformChain(world, entityId, index = null) {
  const map = index || buildEntityIndex(world);
  const chain = [];
  const seen = new Set();
  let currentId = entityId;
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const entity = map.get(currentId);
    if (!entity) break;
    chain.unshift(entity);
    currentId = entity.transform?.parentId || null;
  }
  return chain;
}

/**
 * Convert coordinates local to `entityId` into World-space coordinates.
 */
export function localToWorld(world, entityId, lx = 0, ly = 0, index = null) {
  const chain = getTransformChain(world, entityId, index);
  let pt = { x: lx, y: ly };
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const t = chain[i].transform;
    if (t) {
      pt = applyTransformPoint(t, pt.x, pt.y);
    }
  }
  return pt;
}

/**
 * Convert World-space coordinates (wx, wy) into coordinates local to `entityId`.
 */
export function worldToLocal(world, entityId, wx = 0, wy = 0, index = null) {
  const chain = getTransformChain(world, entityId, index);
  let pt = { x: wx, y: wy };
  for (let i = 0; i < chain.length; i += 1) {
    const t = chain[i].transform;
    if (t) {
      pt = invertTransformPoint(t, pt.x, pt.y);
    }
  }
  return pt;
}

/**
 * Return the 4 world-space corner points of an entity's local bounds.
 */
export function getWorldBoundsCorners(world, entityId, index = null) {
  const map = index || buildEntityIndex(world);
  const entity = map.get(entityId);
  if (!entity?.transform) return [];
  const w = entity.transform.bounds?.width || 0;
  const h = entity.transform.bounds?.height || 0;
  const hw = w / 2;
  const hh = h / 2;
  return [
    localToWorld(world, entityId, -hw, -hh, map),
    localToWorld(world, entityId, hw, -hh, map),
    localToWorld(world, entityId, hw, hh, map),
    localToWorld(world, entityId, -hw, hh, map),
  ];
}
