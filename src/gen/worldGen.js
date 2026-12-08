/**
 * Authoritative World Geography Generator (Sub-pass Refined).
 *
 * Improvements:
 * - Anisotropic curved continent spines + peninsula/land-tail spurs (eliminates oval blobs).
 * - Unified 2-tier domain-warped fBm + ridged mountain spines (cleaner, higher-detail).
 * - Smooth marching-squares vector coastline extraction (eliminates stair-stepped coastlines).
 * - Preserves open ocean margins and all manually protected terrain cells & biome overrides.
 */

import { createRng, hashString } from '../core/rng.js';
import { PERSISTENCE, REALIZATION, createLandmass } from '../core/schema.js';
import { cloneWorld } from '../core/persistence.js';
import { computeWaterDistanceGrid, deriveClimateAndBiomes } from './climateBiome.js';
import { generateRiversAndLakes } from './rivers.js';

const LANDMASS_NAMES = [
  'Aldermere',
  'Vaeloria',
  'Caelmor',
  'Osterra',
  'Tharindor',
  'Keldar',
  'Sunniva',
  'Myrholt',
  'Drakenshore',
  'Elowen',
  'Barrowfen',
  'Veridian',
  'Skaldreach',
  'Corinthia',
  'Harrowind',
  'Solace',
];

export function normalizeLayoutStyle(style) {
  if (style === 'single') return 'single';
  if (style === 'separate' || style === 'twin_continents') return 'separate';
  return 'mixed';
}

function valueNoise2D(ix, iy, seedInt) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seedInt, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function smoothNoise(x, y, seedInt) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = valueNoise2D(ix, iy, seedInt);
  const b = valueNoise2D(ix + 1, iy, seedInt);
  const c = valueNoise2D(ix, iy + 1, seedInt);
  const d = valueNoise2D(ix + 1, iy + 1, seedInt);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x, y, seedInt, octaves = 5) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += smoothNoise(x * freq, y * freq, seedInt + i * 97) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
  }
  return sum / norm;
}

function ridgedFbm(x, y, seedInt, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    const n = smoothNoise(x * freq, y * freq, seedInt + 503 + i * 131);
    const ridge = 1 - Math.abs(n * 2 - 1);
    sum += ridge * ridge * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.12;
  }
  return sum / norm;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-8) return { dist: Math.hypot(px - ax, py - ay), t: 0 };
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  return { dist: Math.hypot(px - (ax + t * vx), py - (ay + t * vy)), t };
}

function buildContinentSpines(continentCount, layoutStyle, rng, aspect, rawStyle = '') {
  const capsules = [];
  const mainAxes = [];
  const basins = [];

  const effectiveCount = layoutStyle === 'single' ? 1 : Math.max(1, Math.min(12, continentCount));
  const centers = [];

  if (effectiveCount === 1) {
    centers.push({
      cx: aspect * (0.48 + (rng.nextFloat() - 0.5) * 0.08),
      cy: 0.5 + (rng.nextFloat() - 0.5) * 0.08,
      sizeWeight: 1.0,
      angle: rng.nextFloat() * Math.PI,
    });
  } else if (rawStyle === 'twin_continents' && effectiveCount === 2) {
    for (let i = 0; i < 2; i += 1) {
      const isLeft = i === 0;
      centers.push({
        cx: isLeft
          ? aspect * (0.26 + (rng.nextFloat() - 0.5) * 0.05)
          : aspect * (0.74 + (rng.nextFloat() - 0.5) * 0.05),
        cy: 0.36 + rng.nextFloat() * 0.28,
        sizeWeight: 1.0,
        angle: (isLeft ? 1 : -1) * (Math.PI * 0.28 + (rng.nextFloat() - 0.5) * 0.8),
      });
    }
  } else {
    // 2D stratified grid placement across [0.15*aspect..0.85*aspect] x [0.17..0.83]
    const colsN = effectiveCount === 2 ? 2 : Math.max(2, Math.ceil(Math.sqrt(effectiveCount * aspect * 0.78)));
    const rowsN = Math.max(1, Math.ceil(effectiveCount / colsN));
    const slots = [];
    for (let r = 0; r < rowsN; r += 1) {
      for (let c = 0; c < colsN; c += 1) {
        slots.push({ r, c });
      }
    }
    // Fisher-Yates shuffle slots deterministically
    for (let i = slots.length - 1; i > 0; i -= 1) {
      const j = rng.nextInt(0, i);
      const tmp = slots[i];
      slots[i] = slots[j];
      slots[j] = tmp;
    }

    const xMin = 0.17 * aspect;
    const xSpan = 0.66 * aspect;
    const yMin = 0.18;
    const ySpan = 0.64;
    const cellW = xSpan / colsN;
    const cellH = ySpan / rowsN;

    for (let i = 0; i < effectiveCount; i += 1) {
      const slot = slots[i];
      let cx = xMin + (slot.c + 0.5 + (rng.nextFloat() - 0.5) * 0.38) * cellW;
      let cy = yMin + (slot.r + 0.5 + (rng.nextFloat() - 0.5) * 0.38) * cellH;
      // Pull corner slots smoothly into elliptical planetary bounds so corners stay open ocean
      const rx = (cx - 0.5 * aspect) / (0.37 * aspect);
      const ry = (cy - 0.5) / 0.35;
      const rEll = Math.hypot(rx, ry);
      if (rEll > 0.94) {
        const pull = 0.92 / rEll;
        cx = 0.5 * aspect + rx * pull * (0.37 * aspect);
        cy = 0.5 + ry * pull * 0.35;
      }

      let sizeWeight = 0.88 + rng.nextFloat() * 0.22;
      if (layoutStyle === 'mixed') {
        // Combine larger multi-kingdom continents with medium & smaller islands
        if (i === 0 || (effectiveCount >= 5 && i === 1)) {
          sizeWeight = 1.24 + rng.nextFloat() * 0.18;
        } else if (i % 3 === 2) {
          sizeWeight = 0.5 + rng.nextFloat() * 0.2;
        } else {
          sizeWeight = 0.82 + rng.nextFloat() * 0.22;
        }
      }
      centers.push({
        cx,
        cy,
        sizeWeight,
        angle: rng.nextFloat() * Math.PI,
      });
    }
  }

  for (let i = 0; i < centers.length; i += 1) {
    const { cx, cy, sizeWeight, angle } = centers[i];
    const scaleFactor =
      effectiveCount === 1
        ? 1.05
        : Math.sqrt(1.55 / Math.max(1.4, effectiveCount)) * sizeWeight;
    const span = Math.max(0.038, Math.min(0.26, (0.13 + rng.nextFloat() * 0.05) * scaleFactor));
    const bend = (rng.nextFloat() - 0.5) * Math.min(0.18, span * 0.7);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const nx = -sin;
    const ny = cos;

    // Elliptical soft containment instead of boxy rectangle clamping
    const clampPt = (px, py) => {
      const rx = (px - 0.5 * aspect) / (0.38 * aspect);
      const ry = (py - 0.5) / 0.36;
      const r = Math.hypot(rx, ry);
      if (r <= 1.0) return { x: px, y: py };
      const k = 0.98 / r;
      return {
        x: 0.5 * aspect + rx * k * (0.38 * aspect),
        y: 0.5 + ry * k * 0.36,
      };
    };

    const p0 = clampPt(cx - cos * span, cy - sin * span);
    const p1 = clampPt(cx + nx * bend, cy + ny * bend);
    const p2 = clampPt(cx + cos * span, cy + sin * span);
    const baseRadius = Math.max(
      0.032,
      Math.min(0.18, (0.095 + 0.04 / Math.sqrt(effectiveCount)) * scaleFactor)
    );

    capsules.push({ ax: p0.x, ay: p0.y, bx: p1.x, by: p1.y, rA: baseRadius * 0.85, rB: baseRadius * 1.1 });
    capsules.push({ ax: p1.x, ay: p1.y, bx: p2.x, by: p2.y, rA: baseRadius * 1.1, rB: baseRadius * 0.8 });
    mainAxes.push({ cx, cy, angle: angle + (rng.nextFloat() - 0.5) * 0.5 });
    basins.push({ cx, cy, sizeWeight });

    // Tapered peninsula / land-tail spurs (scaled cleanly with continent size)
    const spurCount = effectiveCount >= 7 ? 2 : 3;
    for (let s = 0; s < spurCount; s += 1) {
      const anchor = s === 0 ? p0 : s === 1 ? p2 : p1;
      const spurAng = angle + (s % 2 === 0 ? 1 : -1) * (0.65 + rng.nextFloat() * 1.15);
      const spurLen = Math.max(0.04, (0.08 + rng.nextFloat() * 0.11) * scaleFactor);
      const endPt = clampPt(
        anchor.x + Math.cos(spurAng) * spurLen,
        anchor.y + Math.sin(spurAng) * spurLen
      );
      capsules.push({
        ax: anchor.x,
        ay: anchor.y,
        bx: endPt.x,
        by: endPt.y,
        rA: baseRadius * 0.52,
        rB: baseRadius * 0.18,
      });
    }
  }

  return { capsules, mainAxes, basins, effectiveCount };
}

/**
 * Marching-squares vector coastline extractor (interpolates 0.5 boundary across cell quads).
 * Eliminates stair-stepped axis-aligned coastlines.
 */
function extractSmoothCoastlines(waterMask, cols, rows, cellSize) {
  const isLand = (x, y) => (waterMask[y * cols + x] === 0 ? 1 : 0);
  const segs = [];

  for (let y = 0; y < rows - 1; y += 1) {
    for (let x = 0; x < cols - 1; x += 1) {
      const tl = isLand(x, y);
      const tr = isLand(x + 1, y);
      const br = isLand(x + 1, y + 1);
      const bl = isLand(x, y + 1);
      const state = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (state === 0 || state === 15) continue;

      const cx = (x + 0.5) * cellSize;
      const cy = (y + 0.5) * cellSize;
      const top = { x: cx + 0.5 * cellSize, y: cy };
      const right = { x: cx + cellSize, y: cy + 0.5 * cellSize };
      const bottom = { x: cx + 0.5 * cellSize, y: cy + cellSize };
      const left = { x: cx, y: cy + 0.5 * cellSize };

      const pushSeg = (a, b) => segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });

      switch (state) {
        case 1: case 14: pushSeg(left, bottom); break;
        case 2: case 13: pushSeg(bottom, right); break;
        case 3: case 12: pushSeg(left, right); break;
        case 4: case 11: pushSeg(top, right); break;
        case 5: pushSeg(left, top); pushSeg(bottom, right); break;
        case 6: case 9: pushSeg(top, bottom); break;
        case 7: case 8: pushSeg(left, top); break;
        case 10: pushSeg(top, right); pushSeg(left, bottom); break;
        default: break;
      }
    }
  }
  return segs;
}

/**
 * Recompute authoritative coastlines and landmass entities from current waterMask.
 */
export function recomputeCoastlinesAndLandmasses(world, rng = null) {
  const geo = world.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cellSize = geo.cellSize;
  const water = geo.waterMask;

  geo.coastlines = extractSmoothCoastlines(water, cols, rows, cellSize);

  const minCountFactor = Number(world.meta?.worldGenParams?.continentCount) >= 5 ? 0.0009 : 0.002;
  const minCells = Math.max(16, Math.round((cols * rows) * minCountFactor));
  const visited = new Uint8Array(cols * rows);
  const components = [];
  const stack = [];

  for (let i = 0; i < cols * rows; i += 1) {
    if (water[i] !== 0 || visited[i]) continue;
    visited[i] = 1;
    stack.length = 0;
    stack.push(i);
    let count = 0;
    let minX = cols;
    let maxX = 0;
    let minY = rows;
    let maxY = 0;
    let sumX = 0;
    let sumY = 0;

    while (stack.length > 0) {
      const idx = stack.pop();
      const x = idx % cols;
      const y = (idx / cols) | 0;
      count += 1;
      sumX += x;
      sumY += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const neighbors = [
        x > 0 ? idx - 1 : -1,
        x + 1 < cols ? idx + 1 : -1,
        y > 0 ? idx - cols : -1,
        y + 1 < rows ? idx + cols : -1,
      ];
      for (const n of neighbors) {
        if (n >= 0 && !visited[n] && water[n] === 0) {
          visited[n] = 1;
          stack.push(n);
        }
      }
    }

    if (count >= minCells) {
      components.push({
        count,
        cx: ((sumX / count) + 0.5) * cellSize,
        cy: ((sumY / count) + 0.5) * cellSize,
        width: (maxX - minX + 1) * cellSize,
        height: (maxY - minY + 1) * cellSize,
      });
    }
  }

  components.sort((a, b) => b.count - a.count);

  const existingProtected = (world.landmasses || []).filter((l) => l.persistence === PERSISTENCE.PROTECTED);
  const nextLandmasses = [];
  const localRng = rng || createRng(world.meta.seed);

  components.slice(0, 14).forEach((comp, idx) => {
    const existing = world.landmasses?.[idx];
    const id = existing?.id || `land_${idx + 1}`;
    const isProt = existing?.persistence === PERSISTENCE.PROTECTED;
    nextLandmasses.push(
      createLandmass({
        id,
        name: isProt ? existing.name : existing?.name || LANDMASS_NAMES[idx % LANDMASS_NAMES.length] + (idx >= LANDMASS_NAMES.length ? ` ${idx + 1}` : ''),
        realization: existing?.realization || REALIZATION.REALIZED,
        persistence: isProt ? PERSISTENCE.PROTECTED : PERSISTENCE.ESTABLISHED,
        protectedFields: existing?.protectedFields || [],
        transform: {
          parentId: null,
          anchorType: 'world',
          x: Math.round(comp.cx),
          y: Math.round(comp.cy),
          bounds: { width: comp.width, height: comp.height },
        },
        fields: { cellCount: comp.count, areaSqMiles: Math.round(comp.count * (cellSize * cellSize * 0.25)) },
        genParams: { seed: world.meta.seed, style: world.meta.worldGenParams.silhouetteStyle },
      })
    );
  });

  for (const prot of existingProtected) {
    if (!nextLandmasses.some((l) => l.id === prot.id)) {
      nextLandmasses.push(prot);
    }
  }

  world.landmasses = nextLandmasses.length === 0 && localRng ? [] : nextLandmasses;
}

/**
 * Generate authoritative world geography onto a cloned world.
 */
export function generateWorldGeography(baseWorld, overrideParams = {}, { preserveProtected = true } = {}) {
  const world = cloneWorld(baseWorld);
  const params = {
    ...world.meta.worldGenParams,
    ...overrideParams,
  };
  world.meta.worldGenParams = params;
  if (overrideParams.seed) world.meta.seed = overrideParams.seed;

  const seedInt = hashString(world.meta.seed);
  const rng = createRng(seedInt);

  const geo = world.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const total = cols * rows;
  const aspect = geo.width / geo.height; // 1.6 on 1600x1000; all noise & distance runs in 1:1 isotropic space (ix in [0..aspect], iy in [0..1])

  const rawStyle = params.silhouetteStyle || 'mixed';
  const layoutStyle = normalizeLayoutStyle(rawStyle);
  const requestedCount = Math.max(1, Math.min(12, Number(params.continentCount) || 2));
  const continentCount = layoutStyle === 'single' ? 1 : requestedCount;
  const indent = params.coastlineIndentation ?? 0.6;
  const bayDepth = params.bayDepth ?? 0.55;
  const mtnProm = params.mountainProminence ?? 0.6;
  const mtnTrans = params.mountainTransition ?? 0.55;
  const targetLandRatio = Math.max(0.12, Math.min(0.65, params.landToOceanRatio ?? 0.36));

  const { capsules, mainAxes, basins, effectiveCount } = buildContinentSpines(
    continentCount,
    layoutStyle,
    rng,
    aspect,
    rawStyle
  );

  const rawLandScore = new Float32Array(total);
  const warpCacheX = new Float32Array(total);
  const warpCacheY = new Float32Array(total);
  const innerMarginScores = [];
  const baseSepW = 0.108 / Math.pow(Math.max(2, effectiveCount) / 2, 0.22);
  const baseMixW = 0.072 / Math.pow(Math.max(2, effectiveCount) / 2, 0.22);

  for (let y = 0; y < rows; y += 1) {
    const iy = y / (rows - 1);
    const edgeY = Math.min(iy, 1 - iy);
    const tSafeY = Math.min(1, Math.max(0, (edgeY - 0.055) / 0.065));
    const safeY = tSafeY * tSafeY * (3 - 2 * tSafeY);

    for (let x = 0; x < cols; x += 1) {
      const ix = (x / (cols - 1)) * aspect;
      const edgeX = Math.min(ix, aspect - ix);
      const tSafeX = Math.min(1, Math.max(0, (edgeX - 0.055 * aspect) / (0.065 * aspect)));
      const safeX = tSafeX * tSafeX * (3 - 2 * tSafeX);
      const safetyMask = Math.min(safeX, safeY);

      // Unified 2-tier 1:1 isotropic domain warp (zero aspect stretching)
      const macroWx = (fbm(ix * 2.4, iy * 2.4, seedInt + 11, 3) - 0.5) * (0.18 + bayDepth * 0.16);
      const macroWy = (fbm(ix * 2.4 + 19, iy * 2.4 + 31, seedInt + 23, 3) - 0.5) * (0.18 + bayDepth * 0.16);
      const fineWx = (fbm(ix * 7.8 + 3, iy * 7.8 + 7, seedInt + 47, 3) - 0.5) * (0.05 + indent * 0.06);
      const fineWy = (fbm(ix * 7.8 + 21, iy * 7.8 + 13, seedInt + 61, 3) - 0.5) * (0.05 + indent * 0.06);

      const wx = ix + macroWx + fineWx;
      const wy = iy + macroWy + fineWy;
      const idx = y * cols + x;
      warpCacheX[idx] = wx;
      warpCacheY[idx] = wy;

      // Soft, organically warped radial planetary falloff (eliminates boxy corners & straight edges)
      const rPlanet = Math.hypot((wx - 0.5 * aspect) / (0.43 * aspect), (wy - 0.5) / 0.41);
      const tRad = Math.max(0, Math.min(1, (1.03 - rPlanet) / 0.34));
      const radialMask = tRad * tRad * (3 - 2 * tRad);
      const frameMask = safetyMask * radialMask;

      let spineShape = 0;
      for (const cap of capsules) {
        const { dist, t } = distToSegment(wx, wy, cap.ax, cap.ay, cap.bx, cap.by);
        const rad = cap.rA + (cap.rB - cap.rA) * t;
        const val = Math.max(0, 1 - dist / (rad * 1.42));
        if (val > spineShape) spineShape = val;
      }

      if (rawStyle === 'inland_sea') {
        const seaDist = Math.hypot((wx - 0.5 * aspect) / 0.22, (wy - 0.5) / 0.21);
        if (seaDist < 1) {
          spineShape -= (1 - seaDist) * 0.45;
        }
      }

      let channelPenalty = 0;
      if (effectiveCount >= 2 && basins.length >= 2) {
        let d1 = Infinity;
        let d2 = Infinity;
        for (const b of basins) {
          const d = Math.hypot(wx - b.cx, wy - b.cy) / b.sizeWeight;
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) {
            d2 = d;
          }
        }
        const gap = d2 - d1;
        // Organic channel width modulation creates wide seas and natural straits rather than uniform straight cuts
        const oceanNoise = fbm(wx * 2.1 + 5.2, wy * 2.1 + 11.4, seedInt + 997, 3);
        const cw =
          (layoutStyle === 'separate' ? baseSepW : baseMixW) * (0.72 + oceanNoise * 0.65);
        if (gap < cw) {
          const t = Math.max(0, Math.min(1, gap / cw));
          const smooth = t * t * (3 - 2 * t);
          if (layoutStyle === 'separate') {
            spineShape *= smooth;
            channelPenalty = (1 - smooth) * 0.88;
          } else {
            spineShape *= 0.3 + 0.7 * smooth;
            channelPenalty = (1 - smooth) * 0.52;
          }
        }
      }

      const coastDetail = fbm(wx * (4.4 + indent * 6.0), wy * (4.4 + indent * 6.0), seedInt + 71, 5);
      const detailEnvelope = Math.min(1, spineShape * 1.45 + 0.16);
      const archFactor = rawStyle === 'archipelago' ? (fbm(wx * 9.5, wy * 9.5, seedInt + 313, 3) - 0.42) * 0.38 : 0;
      const edgePenalty = (1 - frameMask) * 0.72;
      const rawScore = spineShape * 0.72 + coastDetail * 0.42 * detailEnvelope + archFactor - edgePenalty - channelPenalty;
      const hardSeaChannel =
        layoutStyle === 'separate' && effectiveCount >= 2 && channelPenalty > 0.42;
      const score =
        frameMask <= 0 || hardSeaChannel ? 0 : Math.max(0, rawScore * (0.2 + 0.8 * frameMask));

      rawLandScore[idx] = score;
      if (frameMask > 0.28 && !hardSeaChannel) innerMarginScores.push(score);
    }
  }

  innerMarginScores.sort((a, b) => b - a);
  const multiOceanScale =
    layoutStyle === 'separate' && effectiveCount >= 3
      ? Math.max(0.6, 1 - (effectiveCount - 2) * 0.045)
      : layoutStyle === 'mixed' && effectiveCount >= 4
        ? Math.max(0.7, 1 - (effectiveCount - 3) * 0.032)
        : 1.0;
  const effectiveLandRatio = targetLandRatio * multiOceanScale;
  const targetIdx = Math.min(
    innerMarginScores.length - 1,
    Math.max(20, Math.floor(effectiveLandRatio * total))
  );
  const seaThreshold = innerMarginScores[targetIdx] ?? 0.35;

  const newElev = new Array(total);
  const newWater = new Array(total);

  for (let i = 0; i < total; i += 1) {
    if (preserveProtected && geo.protectedCells?.[i]) {
      newWater[i] = geo.waterMask[i];
      newElev[i] = geo.elevationGrid[i];
      continue;
    }

    const diff = rawLandScore[i] - seaThreshold;
    if (diff <= 0) {
      newWater[i] = 1;
      newElev[i] = Math.round(Math.max(0.05, Math.min(0.32, 0.32 + diff * 0.6)) * 1000) / 1000;
    } else {
      newWater[i] = 0;
      // Gentle rolling lowland relief (0.34 - 0.52)
      const wx = warpCacheX[i];
      const wy = warpCacheY[i];
      const roll = fbm(wx * 6.5, wy * 6.5, seedInt + 401, 3) * 0.11;
      newElev[i] = Math.round(Math.min(0.54, 0.34 + diff * 0.42 + roll) * 1000) / 1000;
    }
  }

  geo.waterMask = newWater;
  geo.elevationGrid = newElev;

  // Multi-axis curved mountain spines & smooth foothills using isotropic coordinates
  const coastDist = computeWaterDistanceGrid(geo, 36);
  const minCoastCells = 2.6 * (10 / (geo.cellSize || 4));
  const rampSpan = 5.5 * (10 / (geo.cellSize || 4));

  for (let i = 0; i < total; i += 1) {
    if (newWater[i] !== 0) continue;
    if (preserveProtected && geo.protectedCells?.[i]) continue;

    const dCoast = coastDist[i];
    const tCoast = Math.max(0, Math.min(1, (dCoast - minCoastCells * 0.45) / rampSpan));
    const interiorWeight = tCoast * tCoast * (3 - 2 * tCoast);
    if (interiorWeight <= 0) continue;

    // Pick local dominant continent axis (so separate continents curve along their own orientations)
    const wx = warpCacheX[i];
    const wy = warpCacheY[i];
    let localAngle = mainAxes[0]?.angle || 0.75;
    let bestAxisDist = Infinity;
    for (const ax of mainAxes) {
      const d = Math.hypot(wx - ax.cx, wy - ax.cy);
      if (d < bestAxisDist) {
        bestAxisDist = d;
        localAngle = ax.angle;
      }
    }
    // Smooth tectonic twist avoids parallel straight-line ranges
    const twist = (fbm(wx * 1.9, wy * 1.9, seedInt + 811, 2) - 0.5) * 1.35;
    const ang = localAngle + twist;
    const cosL = Math.cos(-ang);
    const sinL = Math.sin(-ang);

    const rx = (wx - 0.5 * aspect) * cosL - (wy - 0.5) * sinL;
    const ry = (wx - 0.5 * aspect) * sinL + (wy - 0.5) * cosL;
    const ridgePrimary = ridgedFbm(rx * 4.2 + 6.2, ry * 5.6 + 2.7, seedInt + 907, 4);
    const ridgeCross = ridgedFbm(wx * 3.8 + 1.5, wy * 3.8 + 4.1, seedInt + 1093, 3);
    const ridge = ridgePrimary * 0.72 + ridgeCross * 0.28;

    const foothillBase = Math.max(0, ridge - 0.32);
    const peakLift = Math.pow(foothillBase, 1.35 - mtnTrans * 0.45) * interiorWeight * mtnProm * 1.45;
    newElev[i] = Math.round(Math.min(0.96, newElev[i] + peakLift) * 1000) / 1000;
  }

  if (!preserveProtected) {
    geo.biomeOverrides = {};
    geo.protectedCells = {};
  }

  generateRiversAndLakes(world, params, rng);
  recomputeCoastlinesAndLandmasses(world, rng);
  deriveClimateAndBiomes(world, params);

  return world;
}
