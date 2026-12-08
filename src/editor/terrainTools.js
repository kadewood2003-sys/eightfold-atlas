/**
 * Authoritative World Terrain Brushes (V2 §5, §6):
 * - Land / Sea: raise new land or carve waterways/islands (protected)
 * - Elevation: sculpt colossal custom world-mountains or carve valleys (protected)
 * - Biome: paint specific terrain biomes directly into protected biomeOverrides
 * - Blend: soften elevation and biome transitions between edited and generated regions
 */

import { deriveClimateAndBiomes, getEffectiveBiome } from '../gen/climateBiome.js';
import { recomputeCoastlinesAndLandmasses } from '../gen/worldGen.js';
import { flagTerrainDependencies } from '../gen/routePathing.js';

export function inspectTerrainAt(world, wx, wy) {
  const geo = world?.worldGeo;
  if (!geo || !geo.elevationGrid?.length) return null;
  const cs = geo.cellSize || 10;
  const gx = Math.floor(wx / cs);
  const gy = Math.floor(wy / cs);
  if (gx < 0 || gy < 0 || gx >= geo.gridCols || gy >= geo.gridRows) return null;
  const idx = gy * geo.gridCols + gx;
  return {
    idx,
    gx,
    gy,
    elevation: geo.elevationGrid[idx],
    waterType: geo.waterMask[idx], // 0 = land, 1 = ocean, 2 = lake
    biomeId: getEffectiveBiome(geo, idx),
    isProtectedCell: Boolean(geo.protectedCells?.[idx]),
    isBiomeOverride: Boolean(geo.biomeOverrides?.[idx]),
  };
}

/**
 * Apply a terrain brush stroke directly to `world` (mutates working copy in place for smooth interactive painting;
 * caller manages snapshots or Candidate/working copies).
 */
export function applyTerrainBrush(
  world,
  {
    tool, // 'land_sea' | 'elevation' | 'biome' | 'blend'
    worldX,
    worldY,
    radiusCells = 3,
    mode = 'raise', // 'raise' | 'carve'
    biomeId = 'forest',
    strength = 0.08,
    recomputeTopology = false,
  }
) {
  const geo = world.worldGeo;
  if (!geo || !geo.elevationGrid?.length) return { changedCells: 0 };
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize || 10;
  const cx = Math.floor(worldX / cs);
  const cy = Math.floor(worldY / cs);
  const r = Math.max(1, Math.round(radiusCells));

  let changedCells = 0;
  const touchedIndices = [];
  if (!geo.protectedCells) geo.protectedCells = {};
  if (!geo.biomeOverrides) geo.biomeOverrides = {};

  // Snapshot elevations for blend pass so neighbor reads stay symmetric
  const elevCopy = tool === 'blend' ? [...geo.elevationGrid] : null;

  for (let dy = -r; dy <= r; dy += 1) {
    const gy = cy + dy;
    if (gy < 1 || gy >= rows - 1) continue;
    for (let dx = -r; dx <= r; dx += 1) {
      const gx = cx + dx;
      if (gx < 1 || gx >= cols - 1) continue;
      const dist = Math.hypot(dx, dy);
      if (dist > r + 0.25) continue;

      const falloff = Math.max(0.1, 1 - dist / (r + 0.4));
      const idx = gy * cols + gx;

      if (tool === 'land_sea') {
        if (mode === 'raise') {
          geo.waterMask[idx] = 0;
          geo.elevationGrid[idx] = Math.max(0.37, Math.min(0.65, geo.elevationGrid[idx] + strength * falloff));
          geo.derivedBiomeGrid[idx] = geo.elevationGrid[idx] > 0.56 ? 'highland' : 'plains';
        } else {
          geo.waterMask[idx] = 1;
          geo.elevationGrid[idx] = Math.min(0.28, Math.max(0.06, geo.elevationGrid[idx] - strength * falloff));
          delete geo.biomeOverrides[idx];
          geo.derivedBiomeGrid[idx] = 'shallow_water';
        }
        geo.protectedCells[idx] = true;
        touchedIndices.push(idx);
        changedCells += 1;
      } else if (tool === 'elevation') {
        if (geo.waterMask[idx] !== 0) continue; // Sculpt land relief
        const delta = (mode === 'raise' ? 1 : -1) * strength * 1.45 * falloff;
        geo.elevationGrid[idx] = Math.max(0.34, Math.min(0.99, geo.elevationGrid[idx] + delta));
        if (!geo.biomeOverrides[idx]) {
          if (geo.elevationGrid[idx] >= 0.85) geo.derivedBiomeGrid[idx] = 'snow';
          else if (geo.elevationGrid[idx] >= 0.67) geo.derivedBiomeGrid[idx] = 'mountain';
          else if (geo.elevationGrid[idx] >= 0.57) geo.derivedBiomeGrid[idx] = 'highland';
        }
        geo.protectedCells[idx] = true;
        touchedIndices.push(idx);
        changedCells += 1;
      } else if (tool === 'biome') {
        if (geo.waterMask[idx] !== 0) continue; // Physical water authority preserved
        geo.biomeOverrides[idx] = { biomeId, protected: true };
        changedCells += 1;
      } else if (tool === 'blend') {
        if (geo.waterMask[idx] !== 0) continue;
        const avg =
          (elevCopy[idx] +
            elevCopy[idx - 1] +
            elevCopy[idx + 1] +
            elevCopy[idx - cols] +
            elevCopy[idx + cols]) /
          5;
        geo.elevationGrid[idx] = geo.elevationGrid[idx] + (avg - geo.elevationGrid[idx]) * 0.65 * falloff;
        // Soften non-protected edges by letting derived biome refresh if not explicitly overridden
        if (!geo.biomeOverrides[idx] && !geo.protectedCells[idx]) {
          geo.derivedBiomeGrid[idx] =
            geo.elevationGrid[idx] >= 0.67 ? 'mountain' : geo.elevationGrid[idx] >= 0.57 ? 'highland' : 'plains';
        }
        changedCells += 1;
      }
    }
  }

  let flaggedCount = 0;
  if (touchedIndices.length > 0 && (tool === 'land_sea' || tool === 'elevation')) {
    const dep = flagTerrainDependencies(world, touchedIndices);
    flaggedCount = dep.flaggedCount;
  }

  if (recomputeTopology && changedCells > 0 && (tool === 'land_sea' || tool === 'blend')) {
    recomputeCoastlinesAndLandmasses(world);
    if (tool === 'land_sea') {
      deriveClimateAndBiomes(world);
    }
  }

  return { changedCells, flaggedCount };
}
