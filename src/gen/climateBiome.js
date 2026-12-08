/**
 * Climate & Biome derivation engine with:
 * - 8-neighbor Chamfer coastal distance (eliminates diamond/angular rings)
 * - West-to-east rain-shadow sweep across mountain ridges
 * - Smooth organic noise perturbation on moisture & temperature
 * - Explicit disallowed-biome remapping & strict preservation of biomeOverrides
 */

import { hashString } from '../core/rng.js';

export const BIOMES = {
  ocean: { id: 'ocean', label: 'Deep Ocean', isWater: true },
  shallow_water: { id: 'shallow_water', label: 'Coastal Sea / Lake', isWater: true },
  beach_sand: { id: 'beach_sand', label: 'Coastal Sand', isWater: false },
  plains: { id: 'plains', label: 'Summer Grass Plains', isWater: false },
  savanna: { id: 'savanna', label: 'Dry Savanna', isWater: false },
  desert: { id: 'desert', label: 'Pale Desert', isWater: false },
  forest: { id: 'forest', label: 'Temperate Forest', isWater: false },
  dense_forest: { id: 'dense_forest', label: 'Deep Canopy Forest', isWater: false },
  jungle: { id: 'jungle', label: 'Lush Jungle', isWater: false },
  wetland: { id: 'wetland', label: 'Wetland / Marsh', isWater: false },
  highland: { id: 'highland', label: 'Foothills & Highland', isWater: false },
  mountain: { id: 'mountain', label: 'Folded Mountains', isWater: false },
  tundra: { id: 'tundra', label: 'Tundra', isWater: false },
  snow: { id: 'snow', label: 'Alpine Snow', isWater: false },
};

export const PAINTABLE_BIOMES = [
  'plains',
  'forest',
  'dense_forest',
  'wetland',
  'beach_sand',
  'savanna',
  'desert',
  'jungle',
  'highland',
  'mountain',
  'tundra',
  'snow',
];

export const DISALLOWABLE_BIOMES = ['desert', 'tundra', 'snow', 'jungle', 'wetland', 'savanna'];

const BIOME_FALLBACKS = {
  desert: ['savanna', 'plains'],
  savanna: ['plains', 'highland'],
  jungle: ['dense_forest', 'forest'],
  wetland: ['forest', 'plains'],
  tundra: ['highland', 'plains'],
  snow: ['mountain', 'highland'],
};

function resolveAllowedBiome(candidate, disallowedSet) {
  if (!disallowedSet.has(candidate)) return candidate;
  const fallbacks = BIOME_FALLBACKS[candidate] || ['plains'];
  for (const fb of fallbacks) {
    if (!disallowedSet.has(fb)) return fb;
  }
  return 'plains';
}

function smoothNoise2D(x, y, seedInt) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const hash = (px, py) => {
    let n = Math.imul(px, 374761393) + Math.imul(py, 668265263) + Math.imul(seedInt, 1442695041);
    n = (n ^ (n >>> 13)) >>> 0;
    n = Math.imul(n, 1274126177) >>> 0;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };

  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * 2-pass 8-neighbor Chamfer distance transform (cardinal = 1.0, diagonal = 1.4).
 * Replaces Manhattan BFS so coastal distance contours are circular/organic.
 */
function computeChamferDistance(cols, rows, isSeedFn, maxDist = 48) {
  const scale = 10;
  const maxScaled = maxDist * scale;
  const dist = new Int32Array(cols * rows);
  for (let i = 0; i < cols * rows; i += 1) {
    dist[i] = isSeedFn(i) ? 0 : maxScaled;
  }

  // Forward pass
  for (let y = 0; y < rows; y += 1) {
    const rowOff = y * cols;
    for (let x = 0; x < cols; x += 1) {
      const idx = rowOff + x;
      let d = dist[idx];
      if (d === 0) continue;
      if (x > 0) d = Math.min(d, dist[idx - 1] + 10);
      if (y > 0) {
        d = Math.min(d, dist[idx - cols] + 10);
        if (x > 0) d = Math.min(d, dist[idx - cols - 1] + 14);
        if (x + 1 < cols) d = Math.min(d, dist[idx - cols + 1] + 14);
      }
      dist[idx] = d;
    }
  }

  // Backward pass
  for (let y = rows - 1; y >= 0; y -= 1) {
    const rowOff = y * cols;
    for (let x = cols - 1; x >= 0; x -= 1) {
      const idx = rowOff + x;
      let d = dist[idx];
      if (x + 1 < cols) d = Math.min(d, dist[idx + 1] + 10);
      if (y + 1 < rows) {
        d = Math.min(d, dist[idx + cols] + 10);
        if (x > 0) d = Math.min(d, dist[idx + cols - 1] + 14);
        if (x + 1 < cols) d = Math.min(d, dist[idx + cols + 1] + 14);
      }
      dist[idx] = d;
    }
  }

  const out = new Float32Array(cols * rows);
  for (let i = 0; i < cols * rows; i += 1) {
    out[i] = dist[i] / scale;
  }
  return out;
}

export function computeWaterDistanceGrid(worldGeo, maxDist = 48) {
  return computeChamferDistance(
    worldGeo.gridCols,
    worldGeo.gridRows,
    (i) => worldGeo.waterMask[i] > 0,
    maxDist
  );
}

/**
 * Derive worldGeo.derivedBiomeGrid from authoritative elevation, water, rivers,
 * rain-shadow moisture sweep, and climate parameters. Preserves biomeOverrides.
 */
export function deriveClimateAndBiomes(world, paramsOverride = null) {
  const geo = world.worldGeo;
  const params = paramsOverride || world.meta.worldGenParams;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const total = cols * rows;
  const seedInt = hashString(world.meta.seed || 'eightfold');

  const waterDist = computeChamferDistance(cols, rows, (i) => geo.waterMask[i] > 0, 48);
  const lakeDist = computeChamferDistance(cols, rows, (i) => geo.waterMask[i] === 2, 16);
  const landDist = computeChamferDistance(cols, rows, (i) => geo.waterMask[i] === 0, 14);

  const riverBoost = new Float32Array(total);
  for (const riv of geo.rivers || []) {
    for (const cIdx of riv.cellIndices || []) {
      if (cIdx < 0 || cIdx >= total) continue;
      const cx = cIdx % cols;
      const cy = (cIdx / cols) | 0;
      for (let dy = -2; dy <= 2; dy += 1) {
        const ny = cy + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -2; dx <= 2; dx += 1) {
          const nx = cx + dx;
          if (nx < 0 || nx >= cols) continue;
          const d = Math.hypot(dx, dy);
          if (d <= 2.2) {
            const val = Math.max(0, 0.34 - d * 0.12);
            const nIdx = ny * cols + nx;
            if (val > riverBoost[nIdx]) riverBoost[nIdx] = val;
          }
        }
      }
    }
  }

  const aspect = geo.width / geo.height;

  // West-to-east prevailing wind rain-shadow moisture transport with cross-row diffusion
  const rainShadow = new Float32Array(total);
  const rowMoisture = new Float32Array(rows).fill(0.65);
  for (let x = 0; x < cols; x += 1) {
    for (let y = 0; y < rows; y += 1) {
      const idx = y * cols + x;
      const up = y > 0 ? rowMoisture[y - 1] : rowMoisture[y];
      const dn = y + 1 < rows ? rowMoisture[y + 1] : rowMoisture[y];
      let airMoisture = rowMoisture[y] * 0.7 + (up + dn) * 0.15;
      if (geo.waterMask[idx] > 0) {
        airMoisture = Math.min(0.85, airMoisture + 0.06);
      } else {
        const elev = geo.elevationGrid[idx] ?? 0.4;
        const ridgeDrain = Math.max(0, elev - 0.56) * 0.22;
        rainShadow[idx] = airMoisture - 0.52;
        airMoisture = Math.max(0.18, airMoisture - 0.004 - ridgeDrain);
      }
      rowMoisture[y] = airMoisture;
    }
  }

  const climateBand = params.climateBand || 'mixed';
  const climateBias =
    climateBand === 'tropical'
      ? 0.2
      : climateBand === 'arid'
        ? 0.14
        : climateBand === 'boreal'
          ? -0.22
          : 0;
  const moistureBias =
    climateBand === 'arid'
      ? -0.2
      : climateBand === 'tropical'
        ? 0.12
        : 0;

  const disallowedSet = new Set(params.disallowedBiomes || []);
  const out = new Array(total);

  for (let y = 0; y < rows; y += 1) {
    const iy = y / (rows - 1);
    const latNorm = Math.abs(iy * 2 - 1);

    for (let x = 0; x < cols; x += 1) {
      const idx = y * cols + x;
      const ix = (x / (cols - 1)) * aspect;
      const elev = geo.elevationGrid[idx] ?? 0;
      const w = geo.waterMask[idx] ?? 0;

      if (w === 1) {
        const dLand = landDist[idx];
        const shelfNoise = (smoothNoise2D(ix * 10, iy * 10, seedInt + 41) - 0.5) * 1.4;
        out[idx] = dLand <= 5.5 && dLand + shelfNoise <= 3.6 ? 'shallow_water' : 'ocean';
        continue;
      }

      if (w === 2) {
        out[idx] = 'shallow_water';
        continue;
      }

      const dCoast = waterDist[idx];
      const dLake = lakeDist[idx];
      const noiseT = (smoothNoise2D(ix * 6.5 + 3.1, iy * 6.5 + 7.2, seedInt + 17) - 0.5) * 0.16;
      const pocketT = (smoothNoise2D(ix * 2.1 + 7.4, iy * 2.1 + 2.3, seedInt + 331) - 0.5) * 0.42;
      const latWarp =
        (smoothNoise2D(ix * 2.5 + 1.3, iy * 2.5 + 4.1, seedInt + 509) - 0.5) * 0.3 +
        (smoothNoise2D(ix * 6.0, iy * 6.0, seedInt + 613) - 0.5) * 0.14;

      let latTemp;
      if (climateBand === 'latitude') {
        // Normalize latitude over habitable frame [0.15..0.85] so northern/southern continent margins reach polar cold
        const effLat = Math.min(1, latNorm / 0.68);
        const warpedLat = Math.max(0, Math.min(1, effLat + latWarp));
        latTemp = 1 - Math.pow(warpedLat, 1.1) * 0.96;
      } else if (climateBand === 'mixed') {
        latTemp = 0.72 - latNorm * 0.16 + pocketT * 0.65;
      } else {
        latTemp = 1 - latNorm * 0.72;
      }

      const noiseM =
        (smoothNoise2D(ix * 5.8 + 11.4, iy * 5.8 + 5.7, seedInt + 89) - 0.5) * 0.24 +
        (smoothNoise2D(ix * 14, iy * 14, seedInt + 211) - 0.5) * 0.1;

      const baseTempTerm =
        climateBand === 'latitude'
          ? latTemp * 0.84 + ((params.temperature ?? 0.5) - 0.5) * 0.36
          : latTemp * 0.64 + (params.temperature ?? 0.5) * 0.54;

      const temp = Math.max(
        0,
        Math.min(
          1,
          baseTempTerm +
            climateBias +
            noiseT -
            Math.max(0, elev - 0.48) * 0.92
        )
      );

      const coastHumidity = Math.max(0, 1 - dCoast / 36) * 0.28;
      const moist = Math.max(
        0,
        Math.min(
          1,
          (params.moisture ?? 0.55) * 0.68 +
            moistureBias +
            coastHumidity +
            rainShadow[idx] * 0.32 +
            riverBoost[idx] +
            noiseM -
            Math.max(0, elev - 0.68) * 0.28
        )
      );

      const isLakeMarsh = dLake <= 3.8 && elev < 0.46 && moist >= 0.48 && temp > 0.26;
      const isCoastalMarsh = dCoast <= 6.2 && elev < 0.42 && moist >= 0.63 && temp > 0.3;
      const isRiverFloodplain = riverBoost[idx] >= 0.2 && elev < 0.445 && moist >= 0.6 && temp > 0.3;

      let biome = 'plains';
      const elevJitter = noiseM * 0.08;
      if (elev + elevJitter >= 0.84 || (elev >= 0.72 && temp < 0.27)) {
        biome = 'snow';
      } else if (elev + elevJitter >= 0.67) {
        biome = 'mountain';
      } else if (elev + elevJitter >= 0.56) {
        biome = temp < 0.23 ? 'tundra' : 'highland';
      } else if (isLakeMarsh || isCoastalMarsh || isRiverFloodplain) {
        biome = 'wetland';
      } else if (dCoast <= 2.2 && elev < 0.41 && temp > 0.34 && moist < 0.72) {
        biome = 'beach_sand';
      } else if (temp < 0.23) {
        biome = 'tundra';
      } else if (moist < 0.28 && temp > 0.55) {
        biome = 'desert';
      } else if (moist < 0.4 && temp > 0.57) {
        biome = 'savanna';
      } else if (moist > 0.72 && temp > 0.66) {
        biome = 'jungle';
      } else if (moist > 0.56) {
        biome = 'dense_forest';
      } else if (moist > 0.44) {
        biome = 'forest';
      } else {
        biome = 'plains';
      }

      out[idx] = resolveAllowedBiome(biome, disallowedSet);
    }
  }

  geo.derivedBiomeGrid = out;
  return out;
}

export function getEffectiveBiome(worldGeo, cellIdx) {
  const override = worldGeo.biomeOverrides?.[cellIdx];
  if (override && override.biomeId) return override.biomeId;
  return worldGeo.derivedBiomeGrid?.[cellIdx] || 'ocean';
}
