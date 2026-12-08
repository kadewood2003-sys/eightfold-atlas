/**
 * Deterministic Multi-Scale Pixel-Grid Subdivision Renderer (V2 §13).
 *
 * Guarantees:
 * - Purely world-space anchored (wx, wy): panning never shifts, swims, or re-orients pixels or canopy crowns.
 * - Subdivides base worldGrid cells into 1x, 2x, 4x, or 8x sub-pixels as zoom deepens (no blurry upscaling).
 * - Samples authoritative elevation, waterMask, derivedBiomeGrid, biomeOverrides, and protectedCells cleanly.
 */

import { hashString } from '../core/rng.js';
import { getEffectiveBiome } from '../gen/climateBiome.js';
import { BIOME_RGB, clampByte, shadeTerrainColor } from './palette.js';

export function getSubdivisionFactor(zoom) {
  if (zoom >= 5.0) return 8;
  if (zoom >= 2.6) return 4;
  if (zoom >= 1.25) return 2;
  return 1;
}

function hash2D(ix, iy, seedInt) {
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
  const a = hash2D(ix, iy, seedInt);
  const b = hash2D(ix + 1, iy, seedInt);
  const c = hash2D(ix, iy + 1, seedInt);
  const d = hash2D(ix + 1, iy + 1, seedInt);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function microFbm(x, y, seedInt) {
  return (
    smoothNoise(x, y, seedInt) * 0.65 +
    smoothNoise(x * 2.1, y * 2.1, seedInt + 97) * 0.35
  );
}

/**
 * Deterministic world-anchored forest canopy crown shading (no screen-space drift).
 * Evaluates a jittered 3x3 world-space Voronoi crown grid at world coordinates (wx, wy).
 */
function sampleForestCanopyShade(wx, wy, seedInt, subFactor) {
  const crownSpacing = 2.8;
  const gx = Math.floor(wx / crownSpacing);
  const gy = Math.floor(wy / crownSpacing);

  let bestDist = Infinity;
  let bestCx = 0;
  let bestCy = 0;
  let bestRadius = 1.0;

  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const cxCell = gx + dx;
      const cyCell = gy + dy;
      const jx = 0.2 + hash2D(cxCell, cyCell, seedInt + 701) * 0.6;
      const jy = 0.2 + hash2D(cxCell, cyCell, seedInt + 809) * 0.6;
      const cx = (cxCell + jx) * crownSpacing;
      const cy = (cyCell + jy) * crownSpacing;
      const rad = crownSpacing * (0.34 + hash2D(cxCell, cyCell, seedInt + 911) * 0.14);
      const d = Math.hypot(wx - cx, wy - cy);
      if (d < bestDist) {
        bestDist = d;
        bestCx = cx;
        bestCy = cy;
        bestRadius = rad;
      }
    }
  }

  // Sunlit NW crown highlight, shaded SE rim, deeper forest floor between crowns
  const depthWeight = subFactor >= 4 ? 1.0 : 0.72;
  if (bestDist <= bestRadius) {
    const t = bestDist / bestRadius;
    const nwDir = ((wx - bestCx) + (wy - bestCy)) / (bestRadius * 1.414);
    if (t > 0.78) {
      return 1 - 0.18 * depthWeight;
    }
    return 1 + (0.12 - nwDir * 0.14) * depthWeight;
  }
  return 1 - 0.11 * depthWeight;
}

/**
 * Pure world-space subpixel evaluator. Identical (wx, wy) always returns identical RGBA
 * regardless of viewport position or pan offset.
 */
export function sampleSubpixelColor(world, wx, wy, subFactor, seedInt = null) {
  const geo = world.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize || 4;
  const sInt = seedInt ?? hashString(world.meta?.seed || 'eightfold');

  // Continuous cell-center coordinate space
  const fCol = wx / cs - 0.5;
  const fRow = wy / cs - 0.5;
  const x0 = Math.max(0, Math.min(cols - 1, Math.floor(fCol)));
  const y0 = Math.max(0, Math.min(rows - 1, Math.floor(fRow)));
  const x1 = Math.min(cols - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fCol - x0));
  const ty = Math.max(0, Math.min(1, fRow - y0));

  const idx00 = y0 * cols + x0;
  const idx10 = y0 * cols + x1;
  const idx01 = y1 * cols + x0;
  const idx11 = y1 * cols + x1;

  const isAnyProtected = Boolean(
    geo.protectedCells?.[idx00] ||
      geo.protectedCells?.[idx10] ||
      geo.protectedCells?.[idx01] ||
      geo.protectedCells?.[idx11]
  );

  // Bilinear elevation + subtle deterministic world-space detail
  const e00 = geo.elevationGrid[idx00] ?? 0.1;
  const e10 = geo.elevationGrid[idx10] ?? 0.1;
  const e01 = geo.elevationGrid[idx01] ?? 0.1;
  const e11 = geo.elevationGrid[idx11] ?? 0.1;
  const baseElev =
    (e00 * (1 - tx) + e10 * tx) * (1 - ty) +
    (e01 * (1 - tx) + e11 * tx) * ty;

  // Water continuity aligned with marching-squares 0.5 contour
  const w00 = geo.waterMask[idx00] === 0 ? 1 : -1;
  const w10 = geo.waterMask[idx10] === 0 ? 1 : -1;
  const w01 = geo.waterMask[idx01] === 0 ? 1 : -1;
  const w11 = geo.waterMask[idx11] === 0 ? 1 : -1;
  const waterScalar =
    (w00 * (1 - tx) + w10 * tx) * (1 - ty) +
    (w01 * (1 - tx) + w11 * tx) * ty;

  const isLand = waterScalar >= 0;

  // Subtle world-space elevation micro-relief for subdivided zoom
  const detailAmp = isLand && !isAnyProtected ? (baseElev > 0.54 ? 0.045 : 0.018) : 0.008;
  const elevDetail = (microFbm(wx * 0.45, wy * 0.45, sInt + 521) - 0.5) * detailAmp;
  const elev = Math.max(0.04, Math.min(0.98, baseElev + elevDetail));

  // NW -> SE hillshade from smooth world-space finite difference
  const eNW =
    ((geo.elevationGrid[Math.max(0, y0 - 1) * cols + Math.max(0, x0 - 1)] ?? e00) * (1 - tx) +
      (geo.elevationGrid[Math.max(0, y0 - 1) * cols + x1] ?? e10) * tx) *
      (1 - ty) +
    ((geo.elevationGrid[y0 * cols + Math.max(0, x0 - 1)] ?? e01) * (1 - tx) + e00 * tx) * ty;
  const eSE =
    (e11 * (1 - tx) + (geo.elevationGrid[y1 * cols + Math.min(cols - 1, x1 + 1)] ?? e10) * tx) *
      (1 - ty) +
    ((geo.elevationGrid[Math.min(rows - 1, y1 + 1) * cols + x0] ?? e01) * (1 - tx) +
      (geo.elevationGrid[Math.min(rows - 1, y1 + 1) * cols + Math.min(cols - 1, x1 + 1)] ?? e11) * tx) *
      ty;
  const slopeMicro =
    isLand && !isAnyProtected
      ? (microFbm((wx - 0.8) * 0.45, (wy - 0.8) * 0.45, sInt + 521) -
          microFbm((wx + 0.8) * 0.45, (wy + 0.8) * 0.45, sInt + 521)) *
        (baseElev > 0.54 ? 0.032 : 0.012)
      : 0;
  const slopeNW = (eSE - eNW) * 0.72 + slopeMicro;

  // Pick biome deterministically in world space with smooth organic edge jitter
  const bJitterX = (microFbm(wx * 0.35 + 4, wy * 0.35 + 9, sInt + 617) - 0.5) * 0.42;
  const bJitterY = (microFbm(wx * 0.35 + 17, wy * 0.35 + 2, sInt + 641) - 0.5) * 0.42;
  const sampleCol = Math.max(0, Math.min(cols - 1, Math.round(fCol + bJitterX)));
  const sampleRow = Math.max(0, Math.min(rows - 1, Math.round(fRow + bJitterY)));
  const sampleIdx = sampleRow * cols + sampleCol;
  const clampedNearestIdx =
    Math.max(0, Math.min(rows - 1, Math.round(fRow))) * cols +
    Math.max(0, Math.min(cols - 1, Math.round(fCol)));

  let biomeId;
  let rgb;
  if (!isLand) {
    // Keep water biomes strictly water when coast perturbation puts subpixel in water
    const anyLake =
      geo.waterMask[idx00] === 2 ||
      geo.waterMask[idx10] === 2 ||
      geo.waterMask[idx01] === 2 ||
      geo.waterMask[idx11] === 2;
    if (anyLake || waterScalar > -0.55) {
      biomeId = 'shallow_water';
    } else {
      const nb = getEffectiveBiome(geo, clampedNearestIdx);
      biomeId = nb === 'shallow_water' || nb === 'ocean' ? nb : 'ocean';
    }
    rgb = BIOME_RGB[biomeId] || BIOME_RGB.ocean;
  } else {
    // Respect explicit protected biome overrides strictly on nearest cell
    const override = geo.biomeOverrides?.[clampedNearestIdx];
    if (override && override.biomeId) {
      biomeId = override.biomeId;
      rgb = BIOME_RGB[biomeId] || BIOME_RGB.plains;
    } else {
      const allLand =
        geo.waterMask[idx00] === 0 &&
        geo.waterMask[idx10] === 0 &&
        geo.waterMask[idx01] === 0 &&
        geo.waterMask[idx11] === 0;
      const anyOverride =
        geo.biomeOverrides?.[idx00] ||
        geo.biomeOverrides?.[idx10] ||
        geo.biomeOverrides?.[idx01] ||
        geo.biomeOverrides?.[idx11];

      const b00 = getEffectiveBiome(geo, idx00);
      const b10 = getEffectiveBiome(geo, idx10);
      const b01 = getEffectiveBiome(geo, idx01);
      const b11 = getEffectiveBiome(geo, idx11);

      if (allLand && !anyOverride && !(b00 === b10 && b00 === b01 && b00 === b11)) {
        // Subtle, localized blending strictly along adjacent land biome transitions
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const c00 = BIOME_RGB[b00] || BIOME_RGB.plains;
        const c10 = BIOME_RGB[b10] || BIOME_RGB.plains;
        const c01 = BIOME_RGB[b01] || BIOME_RGB.plains;
        const c11 = BIOME_RGB[b11] || BIOME_RGB.plains;
        rgb = [
          (c00[0] * (1 - sx) + c10[0] * sx) * (1 - sy) + (c01[0] * (1 - sx) + c11[0] * sx) * sy,
          (c00[1] * (1 - sx) + c10[1] * sx) * (1 - sy) + (c01[1] * (1 - sx) + c11[1] * sx) * sy,
          (c00[2] * (1 - sx) + c10[2] * sx) * (1 - sy) + (c01[2] * (1 - sx) + c11[2] * sx) * sy,
        ];
        biomeId = getEffectiveBiome(geo, clampedNearestIdx);
      } else {
        const candidate = getEffectiveBiome(geo, sampleIdx);
        if (candidate === 'ocean' || candidate === 'shallow_water') {
          const landBiomes = [idx00, idx10, idx01, idx11]
            .filter((id) => geo.waterMask[id] === 0)
            .map((id) => getEffectiveBiome(geo, id));
          biomeId = landBiomes[0] || 'beach_sand';
        } else {
          biomeId = candidate;
        }
        rgb = BIOME_RGB[biomeId] || BIOME_RGB.plains;
      }
    }
  }

  const mtnTrans = world.meta?.worldGenParams?.mountainTransition ?? 0.55;
  const shaded = shadeTerrainColor(rgb, elev, !isLand, slopeNW, mtnTrans);

  if (isLand && (biomeId === 'forest' || biomeId === 'dense_forest' || biomeId === 'jungle')) {
    const canopyFactor = sampleForestCanopyShade(wx, wy, sInt, subFactor);
    return [
      clampByte(shaded[0] * canopyFactor),
      clampByte(shaded[1] * canopyFactor),
      clampByte(shaded[2] * canopyFactor),
    ];
  }

  if (isLand && biomeId === 'wetland') {
    // Deterministic world-anchored marsh pools & sedge tussocks
    const marsh = microFbm(wx * 0.68, wy * 0.68, sInt + 991);
    if (marsh < 0.34) {
      // Shallow marsh pool tint
      return [
        clampByte(shaded[0] * 0.78 + 20),
        clampByte(shaded[1] * 0.86 + 24),
        clampByte(shaded[2] * 0.96 + 34),
      ];
    }
    if (marsh > 0.68) {
      // Sedge / reed tussock highlight
      return [
        clampByte(shaded[0] * 1.07),
        clampByte(shaded[1] * 1.06),
        clampByte(shaded[2] * 0.92),
      ];
    }
  }

  return shaded;
}

/**
 * Render a subdivided terrain tile aligned strictly to whole base-cell boundaries.
 */
export function renderSubdividedTerrainTile(
  world,
  targetCanvas,
  { startCol, startRow, colsSpan, rowsSpan, subFactor }
) {
  const geo = world.worldGeo;
  const cs = geo.cellSize || 4;
  const subSize = cs / subFactor;
  const pxW = colsSpan * subFactor;
  const pxH = rowsSpan * subFactor;
  const startSubX = startCol * subFactor;
  const startSubY = startRow * subFactor;

  if (targetCanvas.width !== pxW || targetCanvas.height !== pxH) {
    targetCanvas.width = pxW;
    targetCanvas.height = pxH;
  }
  const ctx = targetCanvas.getContext('2d');
  const img = ctx.createImageData(pxW, pxH);
  const data = img.data;
  const seedInt = hashString(world.meta?.seed || 'eightfold');

  for (let py = 0; py < pxH; py += 1) {
    const wy = (startSubY + py + 0.5) * subSize;
    const rowOffset = py * pxW;
    for (let px = 0; px < pxW; px += 1) {
      const wx = (startSubX + px + 0.5) * subSize;
      const rgb = sampleSubpixelColor(world, wx, wy, subFactor, seedInt);
      const p = (rowOffset + px) * 4;
      data[p] = rgb[0];
      data[p + 1] = rgb[1];
      data[p + 2] = rgb[2];
      data[p + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
}
