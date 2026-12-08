import test from 'node:test';
import assert from 'node:assert/strict';

import { createSampleWorld } from '../src/core/sampleWorld.js';
import { applyTerrainBrush } from '../src/editor/terrainTools.js';
import { getSubdivisionFactor, sampleSubpixelColor } from '../src/render/subdivision.js';

test('getSubdivisionFactor steps cleanly from 1x to 8x across zoom', () => {
  assert.equal(getSubdivisionFactor(0.6), 1);
  assert.equal(getSubdivisionFactor(1.5), 2);
  assert.equal(getSubdivisionFactor(3.2), 4);
  assert.equal(getSubdivisionFactor(6.0), 8);
});

test('Subpixel terrain & canopy evaluation is strictly world-space deterministic (pan-invariant)', () => {
  const world = createSampleWorld();
  const geo = world.worldGeo;

  // Find a forest cell on Aldermere Mainland
  let forestCellIdx = -1;
  for (let i = 0; i < geo.derivedBiomeGrid.length; i += 1) {
    if (geo.waterMask[i] === 0 && (geo.derivedBiomeGrid[i] === 'forest' || geo.derivedBiomeGrid[i] === 'dense_forest')) {
      forestCellIdx = i;
      break;
    }
  }
  assert.ok(forestCellIdx >= 0, 'Expected at least one forest cell in sample world');

  const gx = forestCellIdx % geo.gridCols;
  const gy = (forestCellIdx / geo.gridCols) | 0;
  const wx = (gx + 0.35) * geo.cellSize;
  const wy = (gy + 0.65) * geo.cellSize;

  const c1 = sampleSubpixelColor(world, wx, wy, 4);
  const c2 = sampleSubpixelColor(world, wx, wy, 4);
  assert.deepEqual(c1, c2);

  // Confirm subdivided forest cell has deterministic crown shading variation within the single base cell
  const samples = new Set();
  for (let sy = 0; sy < 8; sy += 1) {
    for (let sx = 0; sx < 8; sx += 1) {
      const rgb = sampleSubpixelColor(
        world,
        gx * geo.cellSize + (sx + 0.5) * (geo.cellSize / 8),
        gy * geo.cellSize + (sy + 0.5) * (geo.cellSize / 8),
        8
      );
      samples.add(rgb.join(','));
    }
  }
  assert.ok(samples.size >= 2, 'Subdivided forest cell should reveal world-locked canopy variation');
});

test('Manual Land/Sea and Biome brush edits propagate cleanly into subdivided pixels', () => {
  const world = createSampleWorld();
  const targetWx = 220;
  const targetWy = 220;

  applyTerrainBrush(world, {
    tool: 'land_sea',
    worldX: targetWx,
    worldY: targetWy,
    radiusCells: 4,
    mode: 'raise',
    recomputeTopology: true,
  });
  applyTerrainBrush(world, {
    tool: 'biome',
    worldX: targetWx,
    worldY: targetWy,
    radiusCells: 3,
    biomeId: 'desert',
  });

  const rgb = sampleSubpixelColor(world, targetWx, targetWy, 8);
  // Desert palette is pale warm tan (~[185..225, 160..195, 110..135]), distinct from deep ocean blue
  assert.ok(rgb[0] > rgb[2] + 35, `Expected warm desert subpixel, got rgb(${rgb.join(',')})`);
});
