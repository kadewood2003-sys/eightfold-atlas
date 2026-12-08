/**
 * Political Territories, Regional Routes, Crossings, and Settlement/Site Anchor Generator (Pass 3+).
 *
 * Implements Canonical Product Concept V2 §6 & §7:
 * - Political territory generation is opt-in; territories overlay geography with rich distinct hues.
 * - Every generated territory includes at least one Capital/Seat settlement plus plausible secondary settlements.
 * - Borders explicitly attach to rivers, coasts, mountain ridges, or open terrain without silent detachment.
 * - Supports interactive Draw, Reshape/Paint, Erase, and Delete Territory tools without touching terrain/settlements.
 * - Preserves all PROTECTED entities and authored fields.
 */

import { createId } from '../core/ids.js';
import { createRng, hashString } from '../core/rng.js';
import {
  PERSISTENCE,
  REALIZATION,
  createRoute,
  createSettlement,
  createSite,
  createTerritory,
} from '../core/schema.js';
import { cloneWorld, mergeEntityRespectingProtection, protectFields } from '../core/persistence.js';
import { buildEntityIndex, localToWorld, worldToLocal } from '../core/transforms.js';
import { computeWaterDistanceGrid } from './climateBiome.js';
import {
  PathHeap,
  computeTerrainRoute,
  detectBorderAttachments,
  flagTerrainDependencies,
  pointInPolygons,
  simplifyPolylineRDP,
} from './routePathing.js';

export { computeTerrainRoute, detectBorderAttachments, flagTerrainDependencies, pointInPolygons };

const REALM_NAMES = [
  'Kingdom of Oakhaven',
  'Grand Duchy of Caelmor',
  'Sovereign Reach of Thalor',
  'Ironcrag League',
  'Sunreach Marches',
  'Silvermere Protectorate',
  'Valenwood Crown',
  'Ashenford Compact',
  'Harrowind Principality',
  'Solace Dominion',
  'Barrowfen Ward',
  'Myrholt Freehold',
];

// High-contrast cartographic territory palette (crimson, cobalt, emerald, plum, ochre, teal)
export const REALM_COLORS = [
  '#c43b49',
  '#3672d9',
  '#289c68',
  '#9452c7',
  '#d9922b',
  '#2298ab',
];

const TOWN_NAMES_A = [
  'Oak', 'Red', 'Ash', 'Stone', 'Silver', 'Alder', 'Cold', 'Briar', 'High', 'Salt', 'Mill', 'Raven',
];
const TOWN_NAMES_B = [
  'haven', 'ford', 'wick', 'watch', 'bridge', 'stead', 'port', 'hold', 'crest', 'vale', 'brook', 'mere',
];

const SITE_PREFIXES = ['Sunken', 'Shattered', 'Mossbound', 'Ashen', 'Gilded', 'Hollow', 'Weeping', 'Iron'];
const SITE_NOUNS = {
  ruin: ['Keep', 'Watchtower', 'Abbey', 'Aqueduct'],
  cave: ['Sea Cave', 'Hollows', 'Grotto', 'Cavern'],
  dungeon: ['Vault', 'Crypts', 'Barrow', 'Catacombs'],
  landmark: ['Standing Stones', 'Beacon', 'Cairn', 'Arch'],
};

const ROAD_NAMES = [
  'Old King’s Way',
  'Ashwater Post Road',
  'Highpass Causeway',
  'Saltwind Coast Road',
  'Merchant’s Spine',
  'Rivergate Track',
  'Borderer’s Trail',
  'Timberwright Way',
];

function simplifyRingRDP(pts, tolerance) {
  if (pts.length <= 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];

  while (stack.length > 0) {
    const [aIdx, bIdx] = stack.pop();
    if (bIdx - aIdx <= 1) continue;
    const a = pts[aIdx];
    const b = pts[bIdx];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);

    let maxD = -1;
    let maxIdx = -1;
    for (let i = aIdx + 1; i < bIdx; i += 1) {
      const p = pts[i];
      const d =
        len > 1e-6
          ? Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len
          : Math.hypot(p.x - a.x, p.y - a.y);
      if (d > maxD) {
        maxD = d;
        maxIdx = i;
      }
    }
    if (maxD > tolerance && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([aIdx, maxIdx], [maxIdx, bIdx]);
    }
  }

  const out = [];
  for (let i = 0; i < pts.length; i += 1) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

/**
 * Extract closed contour rings for region `regionId` on a coarse owner grid via marching squares.
 */
export function extractRegionPolygons(ownerGrid, cCols, cRows, stepWorld, regionId) {
  const segs = [];
  const inside = (x, y) => {
    if (x < 0 || y < 0 || x >= cCols || y >= cRows) return 0;
    return ownerGrid[y * cCols + x] === regionId ? 1 : 0;
  };

  for (let y = -1; y < cRows; y += 1) {
    for (let x = -1; x < cCols; x += 1) {
      const tl = inside(x, y);
      const tr = inside(x + 1, y);
      const br = inside(x + 1, y + 1);
      const bl = inside(x, y + 1);
      const state = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (state === 0 || state === 15) continue;

      const cx = (x + 0.5) * stepWorld;
      const cy = (y + 0.5) * stepWorld;
      const top = { x: Math.round(cx + 0.5 * stepWorld), y: Math.round(cy) };
      const right = { x: Math.round(cx + stepWorld), y: Math.round(cy + 0.5 * stepWorld) };
      const bottom = { x: Math.round(cx + 0.5 * stepWorld), y: Math.round(cy + stepWorld) };
      const left = { x: Math.round(cx), y: Math.round(cy + 0.5 * stepWorld) };

      const add = (a, b) => segs.push({ a, b });
      switch (state) {
        case 1: case 14: add(left, bottom); break;
        case 2: case 13: add(bottom, right); break;
        case 3: case 12: add(left, right); break;
        case 4: case 11: add(top, right); break;
        case 5: add(left, top); add(bottom, right); break;
        case 6: case 9: add(top, bottom); break;
        case 7: case 8: add(left, top); break;
        case 10: add(top, right); add(left, bottom); break;
        default: break;
      }
    }
  }

  if (segs.length === 0) return [];

  const keyPt = (p) => `${p.x},${p.y}`;
  const adj = new Map();
  for (let i = 0; i < segs.length; i += 1) {
    const ka = keyPt(segs[i].a);
    const kb = keyPt(segs[i].b);
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka).push({ idx: i, next: segs[i].b, nextKey: kb });
    adj.get(kb).push({ idx: i, next: segs[i].a, nextKey: ka });
  }

  const used = new Uint8Array(segs.length);
  const rings = [];

  for (let i = 0; i < segs.length; i += 1) {
    if (used[i]) continue;
    used[i] = 1;
    const ring = [segs[i].a, segs[i].b];
    let curKey = keyPt(segs[i].b);
    const startKey = keyPt(segs[i].a);

    for (let guard = 0; guard < segs.length + 2; guard += 1) {
      if (curKey === startKey) break;
      const options = adj.get(curKey) || [];
      let picked = null;
      for (const opt of options) {
        if (!used[opt.idx]) {
          picked = opt;
          break;
        }
      }
      if (!picked) break;
      used[picked.idx] = 1;
      ring.push(picked.next);
      curKey = picked.nextKey;
    }

    if (ring.length >= 6) {
      const simplified = simplifyRingRDP(ring, stepWorld * 1.15);
      if (simplified.length >= 4) {
        rings.push(simplified);
      }
    }
  }

  rings.sort((a, b) => b.length - a.length);
  return rings.slice(0, 3);
}

function findContainingLandmass(world, wx, wy) {
  let best = world.landmasses?.[0] || null;
  let bestDist = Infinity;
  for (const lm of world.landmasses || []) {
    const d = Math.hypot(wx - (lm.transform?.x || 0), wy - (lm.transform?.y || 0));
    if (d < bestDist) {
      bestDist = d;
      best = lm;
    }
  }
  return best;
}

function computePolygonBoundsAndCenter(rings) {
  const mainRing = rings?.[0] || [];
  if (mainRing.length === 0) {
    return { cx: 0, cy: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let sumX = 0;
  let sumY = 0;
  for (const p of mainRing) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    sumX += p.x;
    sumY += p.y;
  }
  return {
    cx: sumX / mainRing.length,
    cy: sumY / mainRing.length,
    width: Math.round(maxX - minX),
    height: Math.round(maxY - minY),
  };
}

/**
 * Generate political territories, settlement/wilderness anchors (with guaranteed
 * capital/seat + secondary settlements per territory), and regional highways
 * while preserving all PROTECTED entities and authored fields.
 */
export function generatePoliticsAndRoutes(
  baseWorld,
  {
    kingdomCount = 3,
    includeDisputed = true,
    settlementCount = 9,
    wildernessSiteCount = 3,
    seed = null,
    regenerateTerritories = true,
    regenerateSettlements = true,
    regenerateRoutes = true,
  } = {}
) {
  const world = cloneWorld(baseWorld);
  const rng = createRng(hashString(seed || `${world.meta.seed}-politics`));
  const geo = world.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize || 4;
  const waterDist = computeWaterDistanceGrid(geo, 32);

  // 1. Political Territories FIRST (so every territory gets guaranteed interior settlements)
  if (regenerateTerritories) {
    const protectedTerritories = (world.territories || []).filter(
      (t) => t.persistence === PERSISTENCE.PROTECTED
    );

    const step = 2;
    const cCols = Math.ceil(cols / step);
    const cRows = Math.ceil(rows / step);
    const cTotal = cCols * cRows;

    const riverCoarse = new Uint8Array(cTotal);
    for (const riv of geo.rivers || []) {
      for (const cIdx of riv.cellIndices || []) {
        const cx = Math.min(cCols - 1, Math.floor((cIdx % cols) / step));
        const cy = Math.min(cRows - 1, Math.floor(((cIdx / cols) | 0) / step));
        riverCoarse[cy * cCols + cx] = 1;
      }
    }

    const rawStyle = world.meta?.worldGenParams?.silhouetteStyle || 'mixed';
    const isSeparateMode = rawStyle === 'separate' || rawStyle === 'twin_continents';
    const targetRealms = Math.max(1, Math.min(12, Number(kingdomCount) || 3));
    const seedPts = [];
    const index = buildEntityIndex(world);

    // Prefer spreading initial realm capitals across habitable lowland/coastal cells and distinct landmasses
    const protPts = protectedTerritories.map((t) => localToWorld(world, t.id, 0, 0, index));
    for (const s of world.settlements || []) {
      if (s.persistence !== PERSISTENCE.PROTECTED) continue;
      const pt = localToWorld(world, s.id, 0, 0, index);
      if (seedPts.every((p) => Math.hypot(p.x - pt.x, p.y - pt.y) >= 180)) {
        seedPts.push(pt);
      }
      if (seedPts.length >= targetRealms) break;
    }

    if (isSeparateMode && (world.landmasses || []).length > 0) {
      // Assign each generated kingdom to its own separate landmass
      const sortedLandmasses = [...world.landmasses].sort(
        (a, b) => (b.fields?.cellCount || 0) - (a.fields?.cellCount || 0)
      );
      for (const lm of sortedLandmasses) {
        if (seedPts.length >= targetRealms) break;
        const lx = lm.transform?.x || 0;
        const ly = lm.transform?.y || 0;
        if (protPts.some((p) => Math.hypot(p.x - lx, p.y - ly) < 75)) continue;
        // Snap landmass centroid to nearest habitable land cell
        let bestLand = null;
        let bestD = Infinity;
        for (let y = 6; y < rows - 6; y += 2) {
          for (let x = 6; x < cols - 6; x += 2) {
            const idx = y * cols + x;
            if (geo.waterMask[idx] !== 0) continue;
            const wx = (x + 0.5) * cs;
            const wy = (y + 0.5) * cs;
            const d = Math.hypot(wx - lx, wy - ly);
            if (d < bestD) {
              bestD = d;
              bestLand = { x: wx, y: wy };
            }
          }
        }
        if (bestLand && seedPts.every((p) => Math.hypot(p.x - bestLand.x, p.y - bestLand.y) >= 65)) {
          seedPts.push(bestLand);
        }
      }
    }

    // Score habitable spots across landmasses so large continents & separate mainlands receive realms
    const realmSpotPool = [];
    for (let y = 12; y < rows - 12; y += 4) {
      for (let x = 12; x < cols - 12; x += 4) {
        const idx = y * cols + x;
        if (geo.waterMask[idx] !== 0) continue;
        const elev = geo.elevationGrid[idx] ?? 0.4;
        if (elev > 0.65) continue;
        const wx = (x + 0.5) * cs;
        const wy = (y + 0.5) * cs;
        realmSpotPool.push({
          x: wx,
          y: wy,
          score: (elev < 0.5 ? 1.2 : 0.7) + (waterDist[idx] <= 4 ? 0.4 : 0) + rng.nextFloat() * 0.4,
        });
      }
    }
    realmSpotPool.sort((a, b) => b.score - a.score);

    const minSeedDist = Math.max(150, Math.min(geo.width, geo.height) * 0.24);
    for (const spot of realmSpotPool) {
      if (seedPts.length >= targetRealms) break;
      const nearProt = protPts.some((p) => Math.hypot(p.x - spot.x, p.y - spot.y) < minSeedDist * 0.75);
      const nearSeed = seedPts.some((p) => Math.hypot(p.x - spot.x, p.y - spot.y) < minSeedDist);
      if (!nearProt && !nearSeed) {
        seedPts.push({ x: spot.x, y: spot.y });
      }
    }
    // Relaxed fallback if small islands need spacing
    for (const spot of realmSpotPool) {
      if (seedPts.length >= targetRealms) break;
      if (seedPts.every((p) => Math.hypot(p.x - spot.x, p.y - spot.y) >= 90)) {
        seedPts.push({ x: spot.x, y: spot.y });
      }
    }

    const ownerGrid = new Int16Array(cTotal).fill(-1);
    const distGrid = new Float64Array(cTotal).fill(Infinity);
    const closed = new Uint8Array(cTotal);
    const heap = new PathHeap();

    seedPts.forEach((pt, rIdx) => {
      const cx = Math.max(0, Math.min(cCols - 1, Math.floor(pt.x / (cs * step))));
      const cy = Math.max(0, Math.min(cRows - 1, Math.floor(pt.y / (cs * step))));
      const node = cy * cCols + cx;
      distGrid[node] = 0;
      ownerGrid[node] = rIdx;
      heap.push(0, node);
    });

    while (heap.size > 0) {
      const { node: u } = heap.pop();
      if (closed[u]) continue;
      closed[u] = 1;
      const cost = distGrid[u];
      const ux = u % cCols;
      const uy = (u / cCols) | 0;
      const owner = ownerGrid[u];

      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = uy + dy;
        if (ny < 0 || ny >= cRows) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = ux + dx;
          if (nx < 0 || nx >= cCols) continue;
          const v = ny * cCols + nx;
          if (closed[v]) continue;
          const gx = Math.min(cols - 1, nx * step);
          const gy = Math.min(rows - 1, ny * step);
          const gIdx = gy * cols + gx;
          if (geo.waterMask[gIdx] !== 0) continue;

          const elev = geo.elevationGrid[gIdx] ?? 0.4;
          const baseDist = dx !== 0 && dy !== 0 ? 1.414 : 1.0;
          const ridgeCost = elev >= 0.58 ? 4.2 : 0;
          const riverCost = riverCoarse[v] ? 5.5 : 0;
          const nextCost = cost + baseDist + ridgeCost + riverCost;

          if (nextCost + 1e-6 < distGrid[v]) {
            distGrid[v] = nextCost;
            ownerGrid[v] = owner;
            heap.push(nextCost, v);
          }
        }
      }
    }

    const generatedTerritories = [];
    for (let rIdx = 0; rIdx < seedPts.length; rIdx += 1) {
      const rings = extractRegionPolygons(ownerGrid, cCols, cRows, cs * step, rIdx);
      if (rings.length === 0) continue;

      const { cx, cy, width, height } = computePolygonBoundsAndCenter(rings);
      const parentLm = findContainingLandmass(world, cx, cy);
      const localPt = parentLm ? worldToLocal(world, parentLm.id, cx, cy) : { x: cx, y: cy };
      const attachments = detectBorderAttachments(world, rings);

      generatedTerritories.push(
        createTerritory({
          id: createId('terr', rng),
          name: REALM_NAMES[rIdx % REALM_NAMES.length],
          kind: 'country',
          colorHint: REALM_COLORS[rIdx % REALM_COLORS.length],
          patternHint: 'solid',
          realization: REALIZATION.REALIZED,
          persistence: PERSISTENCE.CANDIDATE,
          polygons: rings,
          borderAttachments: attachments,
          transform: {
            parentId: parentLm?.id || null,
            anchorType: parentLm ? 'landmass' : 'world',
            x: Math.round(localPt.x),
            y: Math.round(localPt.y),
            bounds: { width, height },
          },
        })
      );
    }

    // Optional disputed march clipped strictly to contiguous land cells along a shared realm frontier
    if (includeDisputed && generatedTerritories.length >= 2) {
      const frontierOwner = new Int16Array(cTotal).fill(-1);
      let seedFrontier = -1;
      for (let cy = 4; cy < cRows - 4 && seedFrontier === -1; cy += 1) {
        for (let cx = 4; cx < cCols - 4; cx += 1) {
          const n = cy * cCols + cx;
          if (ownerGrid[n] !== 0) continue;
          const neighbors = [ownerGrid[n - 1], ownerGrid[n + 1], ownerGrid[n - cCols], ownerGrid[n + cCols]];
          if (neighbors.some((nb) => nb >= 1)) {
            seedFrontier = n;
            break;
          }
        }
      }
      if (seedFrontier !== -1) {
        const fx = seedFrontier % cCols;
        const fy = (seedFrontier / cCols) | 0;
        let landCount = 0;
        for (let dy = -7; dy <= 7; dy += 1) {
          const ny = fy + dy;
          if (ny < 0 || ny >= cRows) continue;
          for (let dx = -7; dx <= 7; dx += 1) {
            const nx = fx + dx;
            if (nx < 0 || nx >= cCols) continue;
            const gx = Math.min(cols - 1, nx * step);
            const gy = Math.min(rows - 1, ny * step);
            if (geo.waterMask[gy * cols + gx] !== 0) continue;
            if (Math.hypot(dx, dy) <= 6.5) {
              frontierOwner[ny * cCols + nx] = 1;
              landCount += 1;
            }
          }
        }
        if (landCount >= 24) {
          const dispRings = extractRegionPolygons(frontierOwner, cCols, cRows, cs * step, 1);
          if (dispRings.length > 0) {
            const { cx, cy, width, height } = computePolygonBoundsAndCenter(dispRings);
            const parentLm = findContainingLandmass(world, cx, cy);
            const localPt = parentLm ? worldToLocal(world, parentLm.id, cx, cy) : { x: cx, y: cy };
            generatedTerritories.push(
              createTerritory({
                id: createId('terr', rng),
                name: 'Vaelmarsh Freeholds',
                kind: 'disputed',
                colorHint: REALM_COLORS[4],
                patternHint: 'hatched',
                realization: REALIZATION.STUB,
                persistence: PERSISTENCE.CANDIDATE,
                polygons: dispRings,
                borderAttachments: detectBorderAttachments(world, dispRings),
                transform: {
                  parentId: parentLm?.id || null,
                  anchorType: parentLm ? 'landmass' : 'world',
                  x: Math.round(localPt.x),
                  y: Math.round(localPt.y),
                  bounds: { width, height },
                },
              })
            );
          }
        }
      }
    }

    const finalTerritories = [...protectedTerritories];
    for (const gt of generatedTerritories) {
      if (protectedTerritories.some((pt) => pt.name === gt.name)) continue;
      finalTerritories.push(gt);
    }
    world.territories = finalTerritories;
  }

  // 2. Settlements & Wilderness Sites (guaranteeing Capital + secondary settlements inside EVERY territory)
  if (regenerateSettlements) {
    const protectedSettlements = (world.settlements || []).filter(
      (s) => s.persistence === PERSISTENCE.PROTECTED
    );
    const existingById = new Map((world.settlements || []).map((s) => [s.id, s]));

    const riverDist = new Float32Array(cols * rows).fill(99);
    for (const riv of geo.rivers || []) {
      for (const cIdx of riv.cellIndices || []) {
        const rx = cIdx % cols;
        const ry = (cIdx / cols) | 0;
        for (let dy = -4; dy <= 4; dy += 1) {
          const ny = ry + dy;
          if (ny < 0 || ny >= rows) continue;
          for (let dx = -4; dx <= 4; dx += 1) {
            const nx = rx + dx;
            if (nx < 0 || nx >= cols) continue;
            const d = Math.hypot(dx, dy);
            const nIdx = ny * cols + nx;
            if (d < riverDist[nIdx]) riverDist[nIdx] = d;
          }
        }
      }
    }

    const candidates = [];
    for (let y = 8; y < rows - 8; y += 2) {
      for (let x = 8; x < cols - 8; x += 2) {
        const idx = y * cols + x;
        if (geo.waterMask[idx] !== 0) continue;
        const elev = geo.elevationGrid[idx] ?? 0.4;
        if (elev > 0.72) continue;

        const wd = waterDist[idx];
        const rd = riverDist[idx];
        const biome = geo.derivedBiomeGrid?.[idx] || 'plains';

        let purpose = 'village';
        let tags = ['AGRICULTURAL'];
        let score = 0.2 + rng.nextFloat() * 0.25;

        if (wd <= 2.2 && elev < 0.46) {
          purpose = 'port';
          tags = ['PORT'];
          score += 1.4 + (rd <= 4.5 ? 0.55 : 0);
        } else if (rd <= 2.4 && elev < 0.54) {
          purpose = 'town';
          tags = ['BRIDGE_CROSSING'];
          score += 1.15;
        } else if (elev >= 0.5 && elev <= 0.66) {
          purpose = 'fortress';
          tags = ['FORTIFIED'];
          score += 0.75;
        } else if (biome === 'plains' || biome === 'forest') {
          score += 0.55;
        }

        candidates.push({
          x: (x + 0.5) * cs,
          y: (y + 0.5) * cs,
          purpose,
          tags,
          score,
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score);

    const chosen = [];
    const minSpacing = Math.max(105, Math.min(geo.width, geo.height) * 0.12);
    const usedNames = new Set(protectedSettlements.map((s) => s.name));
    const occupiedPts = protectedSettlements.map((s) => localToWorld(world, s.id, 0, 0));

    // Preserve settlements referenced by protected routes or child sites/actors
    const protectedRouteIds = new Set();
    for (const r of world.routes || []) {
      if (r.persistence === PERSISTENCE.PROTECTED) {
        if (r.fromId) protectedRouteIds.add(r.fromId);
        if (r.toId) protectedRouteIds.add(r.toId);
      }
    }
    const keptChildren = [];
    for (const s of world.settlements || []) {
      if (s.persistence !== PERSISTENCE.PROTECTED && existingById.has(s.id)) {
        const hasChild =
          protectedRouteIds.has(s.id) ||
          (world.sites || []).some((st) => st.transform?.parentId === s.id) ||
          (world.actors || []).some((ac) => ac.transform?.parentId === s.id);
        if (hasChild) {
          keptChildren.push(s);
          usedNames.add(s.name);
          occupiedPts.push(localToWorld(world, s.id, 0, 0));
        }
      }
    }

    const addSettlementAt = (cand, { isCapital = false, isHub = false } = {}) => {
      let name = `${rng.pick(TOWN_NAMES_A)}${rng.pick(TOWN_NAMES_B)}`;
      let tries = 0;
      while (usedNames.has(name) && tries < 20) {
        name = `${rng.pick(TOWN_NAMES_A)}${rng.pick(TOWN_NAMES_B)}`;
        tries += 1;
      }
      usedNames.add(name);

      const parentLm = findContainingLandmass(world, cand.x, cand.y);
      const localPt = parentLm ? worldToLocal(world, parentLm.id, cand.x, cand.y) : { x: cand.x, y: cand.y };
      const pop = isCapital
        ? 3400 + rng.nextInt(0, 4600)
        : cand.purpose === 'port'
          ? 2000 + rng.nextInt(0, 2600)
          : cand.purpose === 'town'
            ? 900 + rng.nextInt(0, 1400)
            : cand.purpose === 'fortress'
              ? 450 + rng.nextInt(0, 700)
              : 180 + rng.nextInt(0, 350);

      const tags = isCapital ? ['CAPITAL', ...cand.tags.filter((t) => t !== 'CAPITAL')] : cand.tags;
      const created = createSettlement({
        id: createId('set', rng),
        name,
        purpose: isCapital && cand.purpose === 'village' ? 'town' : cand.purpose,
        approxPopulation: pop,
        realization: isHub ? REALIZATION.REALIZED : REALIZATION.STUB,
        persistence: PERSISTENCE.CANDIDATE,
        tags,
        transform: {
          parentId: parentLm?.id || null,
          anchorType: parentLm ? 'landmass' : 'world',
          x: Math.round(localPt.x),
          y: Math.round(localPt.y),
          bounds: { width: isHub ? 180 : 60, height: isHub ? 140 : 60 },
        },
      });
      chosen.push(created);
      occupiedPts.push({ x: cand.x, y: cand.y });
      return created;
    };

    // Guaranteed Capital + Secondary Settlements inside EVERY non-water territory
    let hubAssigned = false;
    for (const terr of world.territories || []) {
      if (terr.kind === 'water' || !Array.isArray(terr.polygons) || terr.polygons.length === 0) continue;
      const insideCands = candidates.filter((c) => pointInPolygons(c.x, c.y, terr.polygons));
      if (insideCands.length === 0) continue;

      const existingInsideCount = occupiedPts.filter((p) => pointInPolygons(p.x, p.y, terr.polygons)).length;
      const bw = terr.transform?.bounds?.width || 0;
      const bh = terr.transform?.bounds?.height || 0;
      const areaApprox = bw * bh;
      const desiredInRealm =
        terr.kind === 'country'
          ? areaApprox > 150000
            ? 3
            : areaApprox > 55000
              ? 2
              : 1
          : 1;

      const needed = Math.max(0, desiredInRealm - existingInsideCount);
      let placedForTerr = 0;

      // Pass A: respect normal minSpacing; Pass B: relax spacing inside small realms so zero kingdoms stay empty
      for (const spacingMult of [0.85, 0.45, 0.15]) {
        if (placedForTerr >= needed) break;
        for (const cand of insideCands) {
          if (placedForTerr >= needed) break;
          if (occupiedPts.some((p) => Math.hypot(p.x - cand.x, p.y - cand.y) < minSpacing * spacingMult)) {
            continue;
          }
          const isCap = terr.kind === 'country' && existingInsideCount === 0 && placedForTerr === 0;
          const isHub = isCap && !hubAssigned;
          if (isHub) hubAssigned = true;
          addSettlementAt(cand, { isCapital: isCap, isHub });
          placedForTerr += 1;
        }
      }
    }

    // Fill any remaining requested settlement slots across habitable land
    const targetTotal = Math.max(protectedSettlements.length + keptChildren.length + chosen.length, Number(settlementCount) || 8);
    for (const cand of candidates) {
      if (protectedSettlements.length + keptChildren.length + chosen.length >= targetTotal) break;
      if (occupiedPts.some((p) => Math.hypot(p.x - cand.x, p.y - cand.y) < minSpacing)) continue;
      const isHub = !hubAssigned && chosen.length === 0 && cand.purpose === 'port';
      if (isHub) hubAssigned = true;
      addSettlementAt(cand, { isCapital: false, isHub });
    }

    world.settlements = [...protectedSettlements, ...keptChildren, ...chosen];

    // Wilderness sites
    const keptSites = (world.sites || []).filter(
      (s) => s.persistence === PERSISTENCE.PROTECTED || s.transform?.anchorType !== 'wilderness'
    );
    const archetypes = ['ruin', 'cave', 'dungeon', 'landmark'];
    const siteSpots = [];
    for (let y = 14; y < rows - 14; y += 5) {
      for (let x = 14; x < cols - 14; x += 5) {
        const idx = y * cols + x;
        if (geo.waterMask[idx] !== 0) continue;
        const elev = geo.elevationGrid[idx] ?? 0.4;
        const biome = geo.derivedBiomeGrid?.[idx] || 'plains';
        if (elev >= 0.52 || biome === 'dense_forest' || biome === 'wetland' || waterDist[idx] <= 2.5) {
          siteSpots.push({ x: (x + 0.5) * cs, y: (y + 0.5) * cs, elev, biome });
        }
      }
    }
    const existingSitesWorld = keptSites.map((s) => localToWorld(world, s.id, 0, 0));
    const settlementWorldPts = world.settlements.map((s) => localToWorld(world, s.id, 0, 0));
    const addedSites = [];
    for (let attempt = 0; attempt < 80 && addedSites.length < wildernessSiteCount && siteSpots.length > 0; attempt += 1) {
      const spot = siteSpots[rng.nextInt(0, siteSpots.length - 1)];
      const nearTown = settlementWorldPts.some((p) => Math.hypot(p.x - spot.x, p.y - spot.y) < 95);
      const nearSite = [...existingSitesWorld, ...addedSites.map((s) => s._w)].some(
        (p) => Math.hypot(p.x - spot.x, p.y - spot.y) < 110
      );
      if (nearTown || nearSite) continue;

      const arch = rng.pick(archetypes);
      const name = `${rng.pick(SITE_PREFIXES)} ${rng.pick(SITE_NOUNS[arch])}`;
      const parentLm = findContainingLandmass(world, spot.x, spot.y);
      const localPt = parentLm ? worldToLocal(world, parentLm.id, spot.x, spot.y) : { x: spot.x, y: spot.y };
      const site = createSite({
        id: createId('site', rng),
        name,
        siteArchetype: arch,
        category: arch === 'landmark' ? 'civic' : 'housing',
        realization: REALIZATION.STUB,
        persistence: PERSISTENCE.CANDIDATE,
        transform: {
          parentId: parentLm?.id || null,
          anchorType: 'wilderness',
          x: Math.round(localPt.x),
          y: Math.round(localPt.y),
          bounds: { width: 70, height: 70 },
        },
        knowledge: {
          gmOnly: false,
          revealed: arch === 'landmark' || arch === 'ruin',
          playerLabel: arch === 'dungeon' ? 'Unmarked Hollow' : null,
        },
      });
      site._w = spot;
      addedSites.push(site);
    }
    for (const s of addedSites) delete s._w;
    world.sites = [...keptSites, ...addedSites];
  }

  // 3. Terrain-Aware Regional Routes & Crossings
  if (regenerateRoutes) {
    const protectedRoutes = (world.routes || []).filter((r) => r.persistence === PERSISTENCE.PROTECTED);
    const settlements = world.settlements || [];
    const index = buildEntityIndex(world);
    const pts = settlements.map((s) => ({
      settlement: s,
      pt: localToWorld(world, s.id, 0, 0, index),
    }));

    const generatedRoutes = [];
    if (pts.length >= 2) {
      const inTree = new Set([0]);
      const edges = [];

      while (inTree.size < pts.length) {
        let bestU = -1;
        let bestV = -1;
        let bestDist = Infinity;
        for (const u of inTree) {
          for (let v = 0; v < pts.length; v += 1) {
            if (inTree.has(v)) continue;
            const d = Math.hypot(pts[u].pt.x - pts[v].pt.x, pts[u].pt.y - pts[v].pt.y);
            if (d < bestDist) {
              bestDist = d;
              bestU = u;
              bestV = v;
            }
          }
        }
        if (bestU === -1 || bestV === -1) break;
        inTree.add(bestV);
        edges.push([bestU, bestV]);
      }

      let loopsAdded = 0;
      for (let i = 0; i < pts.length && loopsAdded < 2; i += 1) {
        for (let j = i + 2; j < pts.length && loopsAdded < 2; j += 1) {
          const exists = edges.some(([a, b]) => (a === i && b === j) || (a === j && b === i));
          if (exists) continue;
          const d = Math.hypot(pts[i].pt.x - pts[j].pt.x, pts[i].pt.y - pts[j].pt.y);
          if (d < 360) {
            edges.push([i, j]);
            loopsAdded += 1;
          }
        }
      }

      const usedRoadNames = new Set(protectedRoutes.map((r) => r.name));
      edges.forEach(([u, v], idx) => {
        const from = pts[u];
        const to = pts[v];
        const alreadyProt = protectedRoutes.some(
          (r) =>
            (r.fromId === from.settlement.id && r.toId === to.settlement.id) ||
            (r.fromId === to.settlement.id && r.toId === from.settlement.id)
        );
        if (alreadyProt) return;

        const { waypoints, crossings } = computeTerrainRoute(world, from.pt, to.pt, { allowFerry: true });
        let rName = ROAD_NAMES[idx % ROAD_NAMES.length];
        if (usedRoadNames.has(rName)) {
          rName = `${from.settlement.name.split(' ')[0]}–${to.settlement.name.split(' ')[0]} Road`;
        }
        usedRoadNames.add(rName);

        const mid = waypoints[Math.floor(waypoints.length / 2)] || from.pt;
        generatedRoutes.push(
          createRoute({
            id: createId('route', rng),
            name: rName,
            roadClass: 'Regional highway',
            fromId: from.settlement.id,
            toId: to.settlement.id,
            waypoints,
            crossings,
            realization: REALIZATION.REALIZED,
            persistence: PERSISTENCE.CANDIDATE,
            transform: {
              parentId: null,
              anchorType: 'world',
              x: Math.round(mid.x),
              y: Math.round(mid.y),
              bounds: { width: 40, height: 40 },
            },
          })
        );
      });
    }

    const idSet = new Set(world.settlements.map((s) => s.id));
    const validProtected = protectedRoutes.filter(
      (r) => (!r.fromId || idSet.has(r.fromId)) && (!r.toId || idSet.has(r.toId))
    );
    world.routes = [...validProtected, ...generatedRoutes];
  }

  return world;
}

/**
 * Paint/Reshape or Erase territory polygon coverage without destroying underlying terrain or settlements.
 */
export function applyTerritoryBrush(
  world,
  {
    mode = 'paint', // 'paint' | 'erase'
    territoryId = null,
    worldX,
    worldY,
    radiusCells = 6,
  }
) {
  const geo = world?.worldGeo;
  if (!geo || !geo.elevationGrid?.length) return { changed: false, deletedIds: [] };

  const step = 2;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize || 4;
  const cCols = Math.ceil(cols / step);
  const cRows = Math.ceil(rows / step);
  const stepWorld = cs * step;

  const brushRadiusWorld = Math.max(stepWorld, radiusCells * cs);
  const minCx = Math.max(0, Math.floor((worldX - brushRadiusWorld) / stepWorld));
  const maxCx = Math.min(cCols - 1, Math.ceil((worldX + brushRadiusWorld) / stepWorld));
  const minCy = Math.max(0, Math.floor((worldY - brushRadiusWorld) / stepWorld));
  const maxCy = Math.min(cRows - 1, Math.ceil((worldY + brushRadiusWorld) / stepWorld));

  const targets =
    territoryId && (world.territories || []).some((t) => t.id === territoryId)
      ? world.territories.filter((t) => t.id === territoryId)
      : mode === 'erase'
        ? [...(world.territories || [])]
        : [];

  if (targets.length === 0) return { changed: false, deletedIds: [] };

  let changed = false;
  const deletedIds = [];

  for (const terr of targets) {
    // Skip territories far from the brush stroke on erase-all
    if (mode === 'erase' && !territoryId) {
      const hitCenter = pointInPolygons(worldX, worldY, terr.polygons);
      const hitRing = (terr.polygons || []).some((ring) =>
        ring.some((p) => Math.hypot(p.x - worldX, p.y - worldY) <= brushRadiusWorld + stepWorld * 3)
      );
      if (!hitCenter && !hitRing) continue;
    }

    const mask = new Uint8Array(cCols * cRows);
    for (let cy = 0; cy < cRows; cy += 1) {
      const wy = (cy + 0.5) * stepWorld;
      for (let cx = 0; cx < cCols; cx += 1) {
        const wx = (cx + 0.5) * stepWorld;
        if (pointInPolygons(wx, wy, terr.polygons)) {
          mask[cy * cCols + cx] = 1;
        }
      }
    }

    let localChanged = false;
    for (let cy = minCy; cy <= maxCy; cy += 1) {
      const wy = (cy + 0.5) * stepWorld;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const wx = (cx + 0.5) * stepWorld;
        if (Math.hypot(wx - worldX, wy - worldY) > brushRadiusWorld) continue;
        const cIdx = cy * cCols + cx;

        if (mode === 'paint') {
          const gx = Math.min(cols - 1, cx * step);
          const gy = Math.min(rows - 1, cy * step);
          if (terr.kind !== 'water' && geo.waterMask[gy * cols + gx] !== 0) continue;
          if (mask[cIdx] !== 1) {
            mask[cIdx] = 1;
            localChanged = true;
          }
        } else if (mode === 'erase') {
          if (mask[cIdx] !== 0) {
            mask[cIdx] = 0;
            localChanged = true;
          }
        }
      }
    }

    if (!localChanged) continue;
    changed = true;

    const nextRings = extractRegionPolygons(mask, cCols, cRows, stepWorld, 1);
    if (nextRings.length === 0) {
      deletedIds.push(terr.id);
    } else {
      terr.polygons = nextRings;
      const { cx, cy, width, height } = computePolygonBoundsAndCenter(nextRings);
      const parentLm = findContainingLandmass(world, cx, cy);
      const localPt = parentLm ? worldToLocal(world, parentLm.id, cx, cy) : { x: cx, y: cy };
      terr.transform.parentId = parentLm?.id || null;
      terr.transform.anchorType = parentLm ? 'landmass' : 'world';
      terr.transform.x = Math.round(localPt.x);
      terr.transform.y = Math.round(localPt.y);
      terr.transform.bounds = { width, height };
      terr.borderAttachments = detectBorderAttachments(world, nextRings);
      protectFields(terr, ['polygons']);
    }
  }

  if (deletedIds.length > 0) {
    const delSet = new Set(deletedIds);
    world.territories = world.territories.filter((t) => !delSet.has(t.id));
  }

  return { changed, deletedIds };
}

/**
 * Remove a territory cleanly without affecting underlying terrain or settlements.
 */
export function deleteTerritory(world, territoryId) {
  const next = cloneWorld(world);
  next.territories = (next.territories || []).filter((t) => t.id !== territoryId);
  return next;
}

/**
 * Finalize political/settlement/site entities after world geography regeneration.
 * Handles opt-in kingdoms toggle, preserves PROTECTED root/territory/settlement entities,
 * re-anchors orphaned landmass parents, and prunes dangling descendants so Save & Keep is never blocked.
 */
export function applyWorldGenPoliticsOption(prevWorld, generatedWorld, params = {}) {
  let out = generatedWorld;

  // Re-anchor any surviving PROTECTED territories/settlements/sites whose landmass ID changed
  const prevIdx = buildEntityIndex(prevWorld);
  const landIds = new Set((out.landmasses || []).map((l) => l.id));
  const reanchorToSurvivingLandmass = (ent) => {
    if (!ent?.transform?.parentId) return;
    if (ent.transform.anchorType === 'landmass' || ent.transform.anchorType === 'wilderness') {
      if (!landIds.has(ent.transform.parentId)) {
        const wpt = localToWorld(prevWorld, ent.id, 0, 0, prevIdx);
        const lm = findContainingLandmass(out, wpt.x, wpt.y);
        if (lm) {
          const lp = worldToLocal(out, lm.id, wpt.x, wpt.y);
          ent.transform.parentId = lm.id;
          ent.transform.x = Math.round(lp.x);
          ent.transform.y = Math.round(lp.y);
        } else {
          ent.transform.parentId = null;
          ent.transform.anchorType = 'world';
          ent.transform.x = Math.round(wpt.x);
          ent.transform.y = Math.round(wpt.y);
        }
      }
    }
  };

  for (const t of out.territories || []) reanchorToSurvivingLandmass(t);
  for (const s of out.settlements || []) reanchorToSurvivingLandmass(s);
  for (const st of out.sites || []) reanchorToSurvivingLandmass(st);

  if (params.generateKingdoms) {
    const rawStyle = params.silhouetteStyle || out.meta?.worldGenParams?.silhouetteStyle || 'mixed';
    const isSeparate = rawStyle === 'separate' || rawStyle === 'twin_continents';
    const reqCount = Math.max(1, Math.min(12, Number(params.kingdomCount) || 3));
    const kCount = isSeparate && (out.landmasses || []).length > 0
      ? Math.min(12, Math.max(1, out.landmasses.length))
      : reqCount;
    out = generatePoliticsAndRoutes(out, {
      kingdomCount: kCount,
      includeDisputed: !isSeparate && params.includeDisputed !== false,
      settlementCount: Math.max(6, kCount * 2 + 2),
      wildernessSiteCount: 3,
      seed: `${params.seed || out.meta.seed}-politics`,
    });
  } else {
    // Pure geography mode: keep only valid PROTECTED territories/settlements and prune dangling descendants
    out.territories = (out.territories || []).filter((t) => t.persistence === PERSISTENCE.PROTECTED);
    out.settlements = (out.settlements || []).filter((s) => s.persistence === PERSISTENCE.PROTECTED);
    out.sites = (out.sites || []).filter(
      (st) => st.persistence === PERSISTENCE.PROTECTED && st.transform?.anchorType === 'wilderness'
    );
  }

  // Fixed-point referential cleanup so deleted non-protected parents never orphan protected children
  let changed = true;
  while (changed) {
    changed = false;
    const validIds = new Set();
    for (const key of ['landmasses', 'territories', 'settlements', 'sites', 'furnishings', 'containers', 'actors', 'statBlocks']) {
      for (const item of out[key] || []) validIds.add(item.id);
    }

    const filterParentValid = (arr) =>
      (arr || []).filter((item) => !item.transform?.parentId || validIds.has(item.transform.parentId));

    const nextSites = filterParentValid(out.sites);
    if (nextSites.length !== (out.sites || []).length) {
      out.sites = nextSites;
      changed = true;
    }
    const nextFurn = filterParentValid(out.furnishings);
    if (nextFurn.length !== (out.furnishings || []).length) {
      out.furnishings = nextFurn;
      changed = true;
    }
    const nextCont = filterParentValid(out.containers);
    if (nextCont.length !== (out.containers || []).length) {
      out.containers = nextCont;
      changed = true;
    }
    const nextActors = (out.actors || []).filter(
      (a) =>
        (!a.transform?.parentId || validIds.has(a.transform.parentId)) &&
        (!a.statBlockId || validIds.has(a.statBlockId))
    );
    if (nextActors.length !== (out.actors || []).length) {
      out.actors = nextActors;
      changed = true;
    }
    const nextRoutes = (out.routes || []).filter(
      (r) => (!r.fromId || validIds.has(r.fromId)) && (!r.toId || validIds.has(r.toId))
    );
    if (nextRoutes.length !== (out.routes || []).length) {
      out.routes = nextRoutes;
      changed = true;
    }
  }

  if (!params.generateKingdoms) {
    const validIds = new Set([
      ...(out.landmasses || []).map((x) => x.id),
      ...(out.territories || []).map((x) => x.id),
      ...(out.settlements || []).map((x) => x.id),
      ...(out.sites || []).map((x) => x.id),
    ]);
    out.loreNotes = (out.loreNotes || []).filter((n) =>
      (n.linkedEntityIds || []).every((id) => validIds.has(id))
    );
  }

  if (out.meta?.campaignState) {
    const hasActive = (out.settlements || []).some((s) => s.id === out.meta.campaignState.activeSettlementId);
    if (!hasActive) {
      out.meta.campaignState.activeSettlementId = out.settlements[0]?.id || null;
    }
  }

  return out;
}

/**
 * Safe re-merge helper when regenerating world geography around protected entities.
 */
export function reapplyNonProtectedPolitics(world, prevWorld) {
  if (!prevWorld) return world;
  const next = cloneWorld(world);
  const prevTerrs = prevWorld.territories || [];
  if (prevTerrs.length > 0 && next.territories.length === 0) {
    next.territories = prevTerrs.map((t) => mergeEntityRespectingProtection(t, t).entity);
  }
  return next;
}
