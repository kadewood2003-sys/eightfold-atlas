import test from 'node:test';
import assert from 'node:assert/strict';

import { PERSISTENCE, VALIDATION_OUTCOME, createWorld } from '../src/core/schema.js';
import { createSampleWorld } from '../src/core/sampleWorld.js';
import { localToWorld } from '../src/core/transforms.js';
import { applyAuthorEdit, commitCandidatePreview, createCandidatePreview } from '../src/core/persistence.js';
import { applySafeRepair, validateWorld } from '../src/core/validation.js';
import { exportWorldJson, importWorldJson } from '../src/core/patch.js';
import { generateWorldGeography } from '../src/gen/worldGen.js';
import {
  REALM_COLORS,
  applyTerritoryBrush,
  applyWorldGenPoliticsOption,
  deleteTerritory,
  generatePoliticsAndRoutes,
  pointInPolygons,
} from '../src/gen/politicsGen.js';
import { applyTerrainBrush } from '../src/editor/terrainTools.js';
import { sampleSubpixelColor } from '../src/render/subdivision.js';

test('Inland lakes exhibit bathymetry gradient and wetlands respect disallowedBiomes', () => {
  const world = generateWorldGeography(createWorld({ seed: 'lake-marsh-test' }), {
    seed: 'lake-marsh-test',
    continentCount: 2,
    inlandLakes: 0.85,
    moisture: 0.72,
    riverAbundance: 0.7,
  });
  const geo = world.worldGeo;

  if (geo.lakes.length > 0) {
    const lake = geo.lakes[0];
    assert.ok(lake.cellIndices.length >= 28, 'Lake should have substantial basin area');
    const elevs = lake.cellIndices.map((idx) => geo.elevationGrid[idx]);
    assert.ok(Math.min(...elevs) < Math.max(...elevs), 'Lake should have deeper center than shoreline');
  }

  // Wetland subpixel shading is pan-invariant / deterministic
  const idxMarsh = geo.derivedBiomeGrid.indexOf('wetland');
  if (idxMarsh !== -1) {
    const cs = geo.cellSize;
    const wx = ((idxMarsh % geo.gridCols) + 0.5) * cs;
    const wy = (((idxMarsh / geo.gridCols) | 0) + 0.5) * cs;
    assert.deepEqual(
      sampleSubpixelColor(world, wx, wy, 4),
      sampleSubpixelColor(world, wx, wy, 4)
    );
  }

  // Disallowing wetland removes wetland from derivedBiomeGrid
  const dryWorld = generateWorldGeography(createWorld({ seed: 'no-marsh-test' }), {
    seed: 'no-marsh-test',
    moisture: 0.75,
    disallowedBiomes: ['wetland'],
  });
  assert.equal(dryWorld.worldGeo.derivedBiomeGrid.includes('wetland'), false);
});

test('Politics, settlement anchors, and terrain-aware routes generate cleanly and commit VALID', () => {
  const geoWorld = generateWorldGeography(createWorld({ seed: 'politics-seed-7' }), {
    seed: 'politics-seed-7',
    continentCount: 2,
    landToOceanRatio: 0.4,
    riverAbundance: 0.65,
  });

  const candidate = generatePoliticsAndRoutes(geoWorld, {
    kingdomCount: 3,
    includeDisputed: true,
    settlementCount: 7,
    wildernessSiteCount: 3,
    seed: 'politics-seed-7-reg',
  });

  const preview = createCandidatePreview(geoWorld, candidate, { summary: 'Test Regions' });
  const commit = commitCandidatePreview(preview);
  assert.equal(commit.committed, true);

  const world = commit.world;
  assert.ok(world.territories.length >= 2, 'Expected generated territories');
  assert.ok(world.settlements.length >= 4, 'Expected generated settlement anchors');
  assert.ok(world.routes.length >= 3, 'Expected generated regional routes');
  assert.equal(validateWorld(world).outcome, VALIDATION_OUTCOME.VALID);

  for (const terr of world.territories) {
    assert.ok(terr.polygons.length >= 1 && terr.polygons[0].length >= 3, `Territory ${terr.name} needs valid polygon`);
  }

  const geo = world.worldGeo;
  for (const s of world.settlements) {
    const pt = localToWorld(world, s.id, 0, 0);
    const gx = Math.floor(pt.x / geo.cellSize);
    const gy = Math.floor(pt.y / geo.cellSize);
    assert.equal(geo.waterMask[gy * geo.gridCols + gx], 0, `Settlement ${s.name} should sit on land`);
  }

  for (const r of world.routes) {
    assert.ok(r.waypoints.length >= 2, `Route ${r.name} needs waypoints`);
  }
});

test('Terrain edits flag dependent territory borders and routes without silently detaching borders', () => {
  const geoWorld = generateWorldGeography(createWorld({ seed: 'dep-flag-test' }), {
    seed: 'dep-flag-test',
    continentCount: 1,
    landToOceanRatio: 0.42,
  });
  const committed = commitCandidatePreview(
    createCandidatePreview(
      geoWorld,
      generatePoliticsAndRoutes(geoWorld, {
        kingdomCount: 2,
        settlementCount: 5,
        wildernessSiteCount: 0,
        includeDisputed: false,
      })
    )
  ).world;

  // Find a territory with a coast or ridge attachment and paint terrain directly on its anchor cell
  const terrWithAtt = committed.territories.find(
    (t) => Array.isArray(t.borderAttachments) && t.borderAttachments.some((a) => a.anchorCells?.length > 0)
  );
  assert.ok(terrWithAtt, 'Expected at least one territory with spatial anchorCells');
  const att = terrWithAtt.borderAttachments.find((a) => a.anchorCells?.length > 0);
  const originalPolySnapshot = JSON.stringify(terrWithAtt.polygons);
  const targetIdx = att.anchorCells[0];
  const cs = committed.worldGeo.cellSize;
  const wx = ((targetIdx % committed.worldGeo.gridCols) + 0.5) * cs;
  const wy = (((targetIdx / committed.worldGeo.gridCols) | 0) + 0.5) * cs;

  applyTerrainBrush(committed, {
    tool: 'land_sea',
    worldX: wx,
    worldY: wy,
    radiusCells: 2,
    mode: 'carve',
    recomputeTopology: true,
  });

  // Border polygon must NOT have been silently detached or dragged
  assert.equal(JSON.stringify(terrWithAtt.polygons), originalPolySnapshot);
  assert.equal(att.status, 'needs_review');

  // Also test carving water across a land route midpoint
  const landRoute = committed.routes.find(
    (r) => r.waypoints.length >= 3 && !(r.crossings || []).some((c) => c.type === 'ferry')
  );
  if (landRoute) {
    const midPt = landRoute.waypoints[Math.floor(landRoute.waypoints.length / 2)];
    applyTerrainBrush(committed, {
      tool: 'land_sea',
      worldX: midPt.x,
      worldY: midPt.y,
      radiusCells: 2,
      mode: 'carve',
      recomputeTopology: true,
    });
    assert.equal(landRoute.fields?.needsReview, true);
  }

  let val = validateWorld(committed);
  assert.equal(val.outcome, VALIDATION_OUTCOME.IMPLAUSIBLE);

  // Repair all flagged dependencies safely
  let repaired = committed;
  while (val.issues.length > 0) {
    const repairable = val.issues.find((i) => i.repairAction);
    if (!repairable) break;
    repaired = applySafeRepair(repaired, repairable);
    val = validateWorld(repaired);
  }
  assert.equal(val.outcome, VALIDATION_OUTCOME.VALID);
});

test('Protected territories, settlements, and routes survive region regeneration', () => {
  const sample = createSampleWorld();
  let edited = applyAuthorEdit(sample, 'terr_oakhaven', { name: 'Authored Oakhaven' }, { protect: true });
  edited = applyAuthorEdit(edited, 'set_oakhaven', { name: 'Oakhaven Prime' }, { protect: true });
  edited = applyAuthorEdit(edited, 'route_kings_way', { name: 'Protected King Road' }, { protect: true });

  const regen = generatePoliticsAndRoutes(edited, {
    kingdomCount: 3,
    settlementCount: 6,
    seed: 'new-pol-seed',
  });

  assert.ok(regen.territories.some((t) => t.id === 'terr_oakhaven' && t.name === 'Authored Oakhaven'));
  assert.ok(regen.settlements.some((s) => s.id === 'set_oakhaven' && s.name === 'Oakhaven Prime'));
  assert.ok(regen.routes.some((r) => r.id === 'route_kings_way' && r.name === 'Protected King Road'));
});

test('Sample world includes populated territory polygons & route waypoints and round-trips cleanly', () => {
  const sample = createSampleWorld();
  assert.equal(validateWorld(sample).outcome, VALIDATION_OUTCOME.VALID);
  assert.ok(sample.territories[0].polygons.length >= 1);
  assert.ok(sample.routes[0].waypoints.length >= 2);

  const reimported = importWorldJson(exportWorldJson(sample));
  assert.equal(reimported.ok, true);
  assert.deepEqual(reimported.world.territories[0].polygons, sample.territories[0].polygons);
  assert.deepEqual(reimported.world.routes[0].waypoints, sample.routes[0].waypoints);
});

test('Opt-in kingdoms default off; when enabled across 3+ seeds every territory has a capital/settlement and distinct colors', () => {
  const base = createWorld({ seed: 'opt-in-check' });
  assert.equal(base.meta.worldGenParams.generateKingdoms, false);
  const geoOnly = generateWorldGeography(base, { seed: 'opt-in-check' });
  assert.equal(geoOnly.territories.length, 0);

  for (const seed of ['alpha-realm-1', 'beta-twin-2', 'gamma-arch-3']) {
    const g = generateWorldGeography(createWorld({ seed }), {
      seed,
      continentCount: 2,
      silhouetteStyle: seed.includes('twin') ? 'twin_continents' : 'organic',
      landToOceanRatio: 0.4,
    });
    const pol = generatePoliticsAndRoutes(g, {
      kingdomCount: 3,
      includeDisputed: true,
      settlementCount: 9,
      seed: `${seed}-pol`,
    });

    const countryColors = new Set();
    for (const terr of pol.territories) {
      if (terr.kind === 'country') countryColors.add(terr.colorHint);
      const inside = pol.settlements.filter((s) => {
        const pt = localToWorld(pol, s.id, 0, 0);
        return pointInPolygons(pt.x, pt.y, terr.polygons);
      });
      assert.ok(inside.length >= 1, `Territory "${terr.name}" (${seed}) must not be empty`);
      if (terr.kind === 'country') {
        assert.ok(inside.some((s) => s.tags.includes('CAPITAL')), `Country "${terr.name}" (${seed}) must have a CAPITAL`);
      }
    }
    assert.ok(countryColors.size >= 2, `Expected distinct territory colors for ${seed}`);
    for (const c of countryColors) {
      assert.ok(REALM_COLORS.includes(c));
    }
  }
});

test('Territory paint/reshape, erase, and delete preserve terrain and settlements', () => {
  const world = createSampleWorld();
  const terrCountBefore = world.territories.length;
  const setCountBefore = world.settlements.length;
  const waterBefore = [...world.worldGeo.waterMask];

  const target = world.territories[0];
  const center = localToWorld(world, target.id, 0, 0);
  // Find a land point just outside target's border to test outward Reshape/Paint
  const geo = world.worldGeo;
  const cs = geo.cellSize;
  let edgePt = target.polygons[0][0];
  for (let y = 10; y < geo.gridRows - 10; y += 2) {
    let found = false;
    for (let x = 10; x < geo.gridCols - 10; x += 2) {
      if (geo.waterMask[y * geo.gridCols + x] !== 0) continue;
      const wx = (x + 0.5) * cs;
      const wy = (y + 0.5) * cs;
      if (!pointInPolygons(wx, wy, target.polygons)) {
        edgePt = { x: wx, y: wy };
        found = true;
        break;
      }
    }
    if (found) break;
  }

  // Paint/expand territory coverage at edge
  const painted = applyTerritoryBrush(world, {
    mode: 'paint',
    territoryId: target.id,
    worldX: edgePt.x,
    worldY: edgePt.y,
    radiusCells: 6,
  });
  assert.equal(painted.changed, true);
  assert.equal(target.persistence, PERSISTENCE.PROTECTED);
  assert.deepEqual(world.worldGeo.waterMask, waterBefore);
  assert.equal(world.settlements.length, setCountBefore);
  assert.ok(painted.changed || target.polygons[0].length >= 3);

  // Erase a bite out of the territory without harming terrain or settlements
  const erased = applyTerritoryBrush(world, {
    mode: 'erase',
    territoryId: target.id,
    worldX: center.x,
    worldY: center.y,
    radiusCells: 5,
  });
  assert.equal(erased.changed, true);
  assert.deepEqual(world.worldGeo.waterMask, waterBefore);
  assert.equal(world.settlements.length, setCountBefore);

  // Delete territory cleanly without affecting settlements or terrain
  const afterDel = deleteTerritory(world, target.id);
  assert.equal(afterDel.territories.length, terrCountBefore - 1);
  assert.equal(afterDel.settlements.length, setCountBefore);
  assert.deepEqual(afterDel.worldGeo.waterMask, waterBefore);
});

test('Geography-only New World from sample world commits VALID with zero broken parent refs', () => {
  const sample = createSampleWorld();
  const geoRaw = generateWorldGeography(sample, { seed: 'geo-only-seed-1', generateKingdoms: false }, { preserveProtected: true });
  const finalized = applyWorldGenPoliticsOption(sample, geoRaw, { seed: 'geo-only-seed-1', generateKingdoms: false });

  assert.equal(finalized.territories.length, 0);
  assert.equal(finalized.settlements.length, 0);
  assert.equal(validateWorld(finalized).outcome, VALIDATION_OUTCOME.VALID);
  const commit = commitCandidatePreview(createCandidatePreview(sample, finalized, { summary: 'Geo Only' }));
  assert.equal(commit.committed, true);
});

test('Single, Separate (4 and 8), and Mixed (8) landmass modes partition cleanly up to 12', () => {
  const singleW = generateWorldGeography(createWorld({ seed: 'single-1' }), {
    seed: 'single-1',
    silhouetteStyle: 'single',
    continentCount: 6,
    landToOceanRatio: 0.36,
  });
  // Primary continent dominates over minor coastal islands
  const sortedSingle = [...singleW.landmasses].sort((a, b) => (b.fields?.cellCount || 0) - (a.fields?.cellCount || 0));
  assert.ok(sortedSingle.length >= 1);
  if (sortedSingle.length > 1) {
    assert.ok(sortedSingle[0].fields.cellCount > sortedSingle[1].fields.cellCount * 3);
  }

  for (const count of [4, 8]) {
    const sepBase = createWorld({ seed: `sep-${count}` });
    const sepGeo = generateWorldGeography(sepBase, {
      seed: `sep-${count}`,
      silhouetteStyle: 'separate',
      continentCount: count,
      landToOceanRatio: 0.34,
      generateKingdoms: true,
    });
    assert.ok(
      sepGeo.landmasses.length >= count,
      `Expected >= ${count} separate landmasses, got ${sepGeo.landmasses.length}`
    );

    const sepPol = applyWorldGenPoliticsOption(sepBase, sepGeo, {
      seed: `sep-${count}`,
      silhouetteStyle: 'separate',
      continentCount: count,
      generateKingdoms: true,
    });
    assert.equal(sepPol.territories.length, Math.min(12, sepGeo.landmasses.length));
    for (const terr of sepPol.territories) {
      const inside = sepPol.settlements.filter((s) => {
        const pt = localToWorld(sepPol, s.id, 0, 0);
        return pointInPolygons(pt.x, pt.y, terr.polygons);
      });
      assert.ok(inside.length >= 1, `Separate kingdom ${terr.name} needs settlement inside`);
    }
  }

  const mixedW = generateWorldGeography(createWorld({ seed: 'mixed-8' }), {
    seed: 'mixed-8',
    silhouetteStyle: 'mixed',
    continentCount: 8,
    landToOceanRatio: 0.34,
  });
  assert.ok(mixedW.landmasses.length >= 4, `Expected multiple mixed landmasses, got ${mixedW.landmasses.length}`);
});

test('Latitude climate produces cooler polar belts and warmer equatorial belt without flat stripes', () => {
  const latWorld = generateWorldGeography(createWorld({ seed: 'lat-climate-1' }), {
    seed: 'lat-climate-1',
    silhouetteStyle: 'mixed',
    continentCount: 4,
    landToOceanRatio: 0.42,
    climateBand: 'latitude',
  });
  const geo = latWorld.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;

  let polarCold = 0;
  let polarLand = 0;
  let eqCold = 0;
  let eqLand = 0;
  for (let y = 0; y < rows; y += 1) {
    const iy = y / (rows - 1);
    const isPolar = iy < 0.25 || iy > 0.75;
    const isEq = iy >= 0.38 && iy <= 0.62;
    if (!isPolar && !isEq) continue;
    for (let x = 0; x < cols; x += 1) {
      const idx = y * cols + x;
      if (geo.waterMask[idx] !== 0) continue;
      const b = geo.derivedBiomeGrid[idx];
      const cold = b === 'snow' || b === 'tundra';
      if (isPolar) {
        polarLand += 1;
        if (cold) polarCold += 1;
      } else {
        eqLand += 1;
        if (cold) eqCold += 1;
      }
    }
  }
  const polarRatio = polarLand > 0 ? polarCold / polarLand : 0;
  const eqRatio = eqLand > 0 ? eqCold / eqLand : 0;
  assert.ok(polarRatio > eqRatio + 0.12, `Expected colder poles (${polarRatio.toFixed(2)}) than equator (${eqRatio.toFixed(2)})`);
});

test('Multi-landmass worlds (4, 8, 10) keep organic open-ocean corners and real ocean separation', () => {
  for (const cfg of [
    { seed: 'ocean-sep-4', silhouetteStyle: 'separate', continentCount: 4 },
    { seed: 'ocean-sep-8', silhouetteStyle: 'separate', continentCount: 8 },
    { seed: 'ocean-sep-10', silhouetteStyle: 'separate', continentCount: 10 },
    { seed: 'ocean-mix-10', silhouetteStyle: 'mixed', continentCount: 10 },
  ]) {
    const w = generateWorldGeography(createWorld({ seed: cfg.seed }), {
      ...cfg,
      landToOceanRatio: 0.36,
    });
    const geo = w.worldGeo;
    const cols = geo.gridCols;
    const rows = geo.gridRows;

    // Corner quadrants (outer 12% x 12% corners) stay open ocean — zero boxy rectangular corners
    const cxPad = Math.floor(cols * 0.12);
    const cyPad = Math.floor(rows * 0.12);
    let cornerLand = 0;
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const inCorner =
          (x < cxPad || x >= cols - cxPad) && (y < cyPad || y >= rows - cyPad);
        if (inCorner && geo.waterMask[y * cols + x] === 0) cornerLand += 1;
      }
    }
    assert.equal(cornerLand, 0, `Expected 0 corner land cells for ${cfg.seed}, got ${cornerLand}`);

    // Genuine ocean expanse (at least 60% total ocean on multi-continent default ratio)
    const oceanCells = geo.waterMask.filter((v) => v === 1).length;
    assert.ok(oceanCells / (cols * rows) >= 0.6, `Expected >= 60% open ocean for ${cfg.seed}`);
    if (cfg.silhouetteStyle === 'separate') {
      assert.ok(w.landmasses.length >= cfg.continentCount, `Expected >= ${cfg.continentCount} landmasses for ${cfg.seed}`);
    }
  }
});
