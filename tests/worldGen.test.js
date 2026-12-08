import test from 'node:test';
import assert from 'node:assert/strict';

import { createWorld, VALIDATION_OUTCOME } from '../src/core/schema.js';
import { createSampleWorld } from '../src/core/sampleWorld.js';
import { localToWorld } from '../src/core/transforms.js';
import { validateWorld } from '../src/core/validation.js';
import { generateWorldGeography } from '../src/gen/worldGen.js';
import { computeWaterDistanceGrid, deriveClimateAndBiomes, getEffectiveBiome } from '../src/gen/climateBiome.js';
import { applyTerrainBrush } from '../src/editor/terrainTools.js';
import { exportWorldJson, importWorldJson } from '../src/core/patch.js';

test('Generated continents stay inside open ocean margins across multiple seeds and styles', () => {
  const configs = [
    { seed: 'seed-alpha-1', continentCount: 2, silhouetteStyle: 'organic', landToOceanRatio: 0.38 },
    { seed: 'seed-inland-303', continentCount: 2, silhouetteStyle: 'inland_sea', landToOceanRatio: 0.42 },
    { seed: 'seed-arch-202', continentCount: 3, silhouetteStyle: 'archipelago', landToOceanRatio: 0.36 },
    { seed: 'seed-twin-404', continentCount: 2, silhouetteStyle: 'twin_continents', landToOceanRatio: 0.34 },
  ];

  for (const cfg of configs) {
    const world = generateWorldGeography(createWorld({ seed: cfg.seed }), cfg);
    const geo = world.worldGeo;
    const cols = geo.gridCols;
    const rows = geo.gridRows;
    const padX = Math.floor(cols * 0.05);
    const padY = Math.floor(rows * 0.05);

    // Outer 5% ocean perimeter must remain 100% ocean (zero edge clipping)
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        if (x < padX || x >= cols - padX || y < padY || y >= rows - padY) {
          assert.equal(geo.waterMask[y * cols + x], 1, `Edge (${x},${y}) clipped for ${cfg.seed}`);
        }
      }
    }

    assert.ok(world.landmasses.length >= 1, `Expected landmass entities for ${cfg.seed}`);
    if (cfg.silhouetteStyle === 'twin_continents') {
      assert.ok(world.landmasses.length >= 2, `Twin Mainlands should keep >= 2 separated landmasses for ${cfg.seed}`);
    }
    assert.ok(geo.coastlines.length > 20, `Expected coastline segments for ${cfg.seed}`);
    assert.equal(validateWorld(world).outcome, VALIDATION_OUTCOME.VALID);
  }
});

test('No orphaned shallow_water smudges appear in deep open ocean', () => {
  const world = generateWorldGeography(createWorld({ seed: 'shelf-check' }), {
    seed: 'shelf-check',
    continentCount: 2,
    silhouetteStyle: 'archipelago',
  });
  const geo = world.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;

  for (let y = 6; y < rows - 6; y += 1) {
    for (let x = 6; x < cols - 6; x += 1) {
      const idx = y * cols + x;
      if (geo.waterMask[idx] === 1 && geo.derivedBiomeGrid[idx] === 'shallow_water') {
        let foundLandNearby = false;
        for (let dy = -6; dy <= 6 && !foundLandNearby; dy += 1) {
          for (let dx = -6; dx <= 6; dx += 1) {
            if (geo.waterMask[(y + dy) * cols + (x + dx)] === 0) {
              foundLandNearby = true;
              break;
            }
          }
        }
        assert.equal(foundLandNearby, true, `Orphaned shallow_water at (${x},${y})`);
      }
    }
  }
});

test('Sample world settlements and wilderness sites sit on valid land cells', () => {
  const world = createSampleWorld();
  const geo = world.worldGeo;
  for (const id of ['set_oakhaven', 'set_redford', 'site_sunken_vault']) {
    const pt = localToWorld(world, id, 0, 0);
    const gx = Math.floor(pt.x / geo.cellSize);
    const gy = Math.floor(pt.y / geo.cellSize);
    assert.equal(geo.waterMask[gy * geo.gridCols + gx], 0, `Expected ${id} on land at (${gx},${gy})`);
  }
});

test('Disallowed biomes are remapped during climate derivation', () => {
  const world = generateWorldGeography(createWorld({ seed: 'arid-test' }), {
    seed: 'arid-test',
    climateBand: 'arid',
    temperature: 0.85,
    moisture: 0.15,
    disallowedBiomes: ['desert', 'snow'],
  });
  const biomes = new Set(world.worldGeo.derivedBiomeGrid);
  assert.equal(biomes.has('desert'), false);
  assert.equal(biomes.has('snow'), false);
});

test('Terrain brushes mark cells protected and biome overrides survive re-derivation & world regen', () => {
  let world = generateWorldGeography(createWorld({ seed: 'brush-test' }), {
    seed: 'brush-test',
    continentCount: 1,
    landToOceanRatio: 0.4,
  });

  // Paint a protected island at (250, 250) and sculpt a mountain + biome override
  applyTerrainBrush(world, {
    tool: 'land_sea',
    worldX: 250,
    worldY: 250,
    radiusCells: 3,
    mode: 'raise',
    recomputeTopology: true,
  });
  applyTerrainBrush(world, {
    tool: 'elevation',
    worldX: 250,
    worldY: 250,
    radiusCells: 2,
    mode: 'raise',
  });
  applyTerrainBrush(world, {
    tool: 'biome',
    worldX: 250,
    worldY: 250,
    radiusCells: 1,
    biomeId: 'jungle',
  });

  const cs = world.worldGeo.cellSize;
  const idx = Math.floor(250 / cs) * world.worldGeo.gridCols + Math.floor(250 / cs);
  assert.equal(world.worldGeo.waterMask[idx], 0);
  assert.equal(world.worldGeo.protectedCells[idx], true);
  assert.equal(getEffectiveBiome(world.worldGeo, idx), 'jungle');

  // Re-deriving climate must NOT overwrite protected biome override
  deriveClimateAndBiomes(world, { ...world.meta.worldGenParams, climateBand: 'boreal', temperature: 0.1 });
  assert.equal(getEffectiveBiome(world.worldGeo, idx), 'jungle');

  // Regenerating world with preserveProtected: true must preserve protected land & biome override
  const regen = generateWorldGeography(world, { seed: 'brush-test-new', continentCount: 2 }, { preserveProtected: true });
  assert.equal(regen.worldGeo.waterMask[idx], 0);
  assert.equal(getEffectiveBiome(regen.worldGeo, idx), 'jungle');

  // Round-trip JSON preserves terrain & overrides
  const round = importWorldJson(exportWorldJson(regen));
  assert.equal(round.ok, true);
  assert.equal(getEffectiveBiome(round.world.worldGeo, idx), 'jungle');
});

function segmentsIntersect(a, b, c, d) {
  const ccw = (p1, p2, p3) => (p3.y - p1.y) * (p2.x - p1.x) > (p2.y - p1.y) * (p3.x - p1.x);
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}

test('Rivers form loop-free monotonic paths with valid outlets across multiple seeds', () => {
  const configs = [
    { seed: 'aldermere-101', continentCount: 2, silhouetteStyle: 'organic', landToOceanRatio: 0.36, riverAbundance: 0.65 },
    { seed: 'seed-arch-202', continentCount: 3, silhouetteStyle: 'archipelago', landToOceanRatio: 0.36, riverAbundance: 0.7 },
    { seed: 'seed-inland-303', continentCount: 2, silhouetteStyle: 'inland_sea', landToOceanRatio: 0.42, riverAbundance: 0.7 },
    { seed: 'seed-twin-404', continentCount: 2, silhouetteStyle: 'twin_continents', landToOceanRatio: 0.34, riverAbundance: 0.7 },
  ];

  for (const cfg of configs) {
    const world = generateWorldGeography(createWorld({ seed: cfg.seed }), cfg);
    const geo = world.worldGeo;
    assert.ok(geo.rivers.length >= 2, `Expected >= 2 rivers for ${cfg.seed}`);

    const allOwnedCells = new Set();
    for (const riv of geo.rivers) {
      assert.ok(['ocean', 'lake', 'confluence'].includes(riv.outletType), `Invalid outletType ${riv.outletType}`);
      assert.ok(riv.points.length >= 4, `River ${riv.name} too short`);

      // No duplicate cells (no loops)
      const uniqueCells = new Set(riv.cellIndices);
      assert.equal(uniqueCells.size, riv.cellIndices.length, `Loop detected in river ${riv.name} (${cfg.seed})`);

      // Verify outlet actually terminates in water or an existing river cell
      const lastCell = riv.cellIndices[riv.cellIndices.length - 1];
      if (riv.outletType === 'ocean') {
        assert.equal(geo.waterMask[lastCell], 1, `Ocean river ${riv.name} did not reach ocean`);
      } else if (riv.outletType === 'lake') {
        assert.equal(geo.waterMask[lastCell], 2, `Lake river ${riv.name} did not reach lake`);
      } else if (riv.outletType === 'confluence') {
        assert.equal(allOwnedCells.has(lastCell), true, `Confluence river ${riv.name} missing target stem`);
      }

      // Verify polyline has no self-intersections
      for (let i = 0; i < riv.points.length - 3; i += 1) {
        for (let j = i + 2; j < riv.points.length - 1; j += 1) {
          assert.equal(
            segmentsIntersect(riv.points[i], riv.points[i + 1], riv.points[j], riv.points[j + 1]),
            false,
            `Self-intersecting polyline on ${riv.name} (${cfg.seed})`
          );
        }
      }

      for (let k = 0; k < riv.cellIndices.length - 1; k += 1) {
        allOwnedCells.add(riv.cellIndices[k]);
      }
    }
  }
});

test('Multi-seed isotropic generation produces north-south and diagonal river/landmass orientations', () => {
  let verticalSpanCount = 0;
  let tallOrDiagonalLandmassCount = 0;

  for (const seed of ['iso-seed-1', 'iso-seed-2', 'iso-seed-3', 'iso-seed-4', 'iso-seed-5']) {
    const world = generateWorldGeography(createWorld({ seed }), {
      seed,
      continentCount: 2,
      silhouetteStyle: 'organic',
      landToOceanRatio: 0.36,
    });
    for (const land of world.landmasses) {
      const b = land.transform.bounds;
      if (b.height > 0 && b.height >= b.width * 0.72) {
        tallOrDiagonalLandmassCount += 1;
      }
    }
    for (const riv of world.worldGeo.rivers) {
      const dx = Math.abs(riv.outlet.x - riv.source.x);
      const dy = Math.abs(riv.outlet.y - riv.source.y);
      if (dy >= dx * 0.65 && dy >= 24) {
        verticalSpanCount += 1;
      }
    }
  }

  assert.ok(tallOrDiagonalLandmassCount >= 2, `Expected varied tall/diagonal landmasses, got ${tallOrDiagonalLandmassCount}`);
  assert.ok(verticalSpanCount >= 4, `Expected meaningful N-S/diagonal rivers across seeds, got ${verticalSpanCount}`);
});
