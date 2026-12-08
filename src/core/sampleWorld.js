/**
 * Canonical V2 fixture world with Pass 2 generated geography + Pass 1 entities.
 */

import {
  PERSISTENCE,
  REALIZATION,
  createActor,
  createContainer,
  createFurnishing,
  createLoreNote,
  createRoute,
  createSettlement,
  createSite,
  createStatBlock,
  createTerritory,
  createWorld,
} from './schema.js';
import { generateWorldGeography } from '../gen/worldGen.js';
import { REALM_COLORS, generatePoliticsAndRoutes } from '../gen/politicsGen.js';
import { computeTerrainRoute, pointInPolygons } from '../gen/routePathing.js';

function findRepresentativeLandOffset(world, landmass, preferCoastal = false) {
  const geo = world.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize;
  const lx = landmass.transform.x;
  const ly = landmass.transform.y;

  let best = { x: 0, y: 0, score: -Infinity };
  for (let y = 8; y < rows - 8; y += 2) {
    for (let x = 8; x < cols - 8; x += 2) {
      const idx = y * cols + x;
      if (geo.waterMask[idx] !== 0) continue;
      const wx = (x + 0.5) * cs;
      const wy = (y + 0.5) * cs;
      const dCenter = Math.hypot(wx - lx, wy - ly);
      const isCoastal =
        geo.waterMask[idx - 1] === 1 ||
        geo.waterMask[idx + 1] === 1 ||
        geo.waterMask[idx - cols] === 1 ||
        geo.waterMask[idx + cols] === 1;
      const score = preferCoastal
        ? (isCoastal ? 500 : 0) - dCenter * 0.4
        : 300 - dCenter * 0.5;
      if (score > best.score) {
        best = { x: Math.round(wx - lx), y: Math.round(wy - ly), score };
      }
    }
  }
  return { x: best.x, y: best.y };
}

function snapToNearestLandOffset(world, landmass, targetOx, targetOy) {
  const geo = world.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize;
  const lx = landmass.transform.x;
  const ly = landmass.transform.y;
  const tx = lx + targetOx;
  const ty = ly + targetOy;

  let best = { x: targetOx, y: targetOy, d: Infinity };
  for (let y = 4; y < rows - 4; y += 1) {
    for (let x = 4; x < cols - 4; x += 1) {
      const idx = y * cols + x;
      if (geo.waterMask[idx] !== 0) continue;
      const wx = (x + 0.5) * cs;
      const wy = (y + 0.5) * cs;
      const d = Math.hypot(wx - tx, wy - ty);
      if (d < best.d) {
        best = { x: Math.round(wx - lx), y: Math.round(wy - ly), d };
      }
    }
  }
  return { x: best.x, y: best.y };
}

export function createSampleWorld() {
  const base = createWorld({
    worldId: 'world_aldermere_v2',
    name: 'Aldermere (V2 Sample)',
    seed: 'aldermere-101',
    width: 1600,
    height: 1000,
    activeDaypart: 'Day',
  });

  const world = generateWorldGeography(base, {
    seed: 'aldermere-101',
    continentCount: 2,
    silhouetteStyle: 'organic',
    landToOceanRatio: 0.36,
    mountainProminence: 0.62,
    riverAbundance: 0.65,
  });

  if (world.landmasses[0]) {
    world.landmasses[0].id = 'land_aldermere';
    world.landmasses[0].name = 'Aldermere Mainland';
  }
  const mainLand = world.landmasses[0] || { id: null, transform: { x: 800, y: 500 } };
  const coastalPt = findRepresentativeLandOffset(world, mainLand, true);
  const inlandPt = findRepresentativeLandOffset(world, mainLand, false);
  const redfordPt = snapToNearestLandOffset(world, mainLand, inlandPt.x + 80, inlandPt.y - 30);
  const vaultPt = snapToNearestLandOffset(world, mainLand, coastalPt.x - 45, coastalPt.y + 35);

  const oakhavenWorldPt = { x: mainLand.transform.x + coastalPt.x, y: mainLand.transform.y + coastalPt.y };
  const redfordWorldPt = { x: mainLand.transform.x + redfordPt.x, y: mainLand.transform.y + redfordPt.y };

  // Generate sample political boundaries + guaranteed interior settlements while preserving canonical sample IDs
  const polPreview = generatePoliticsAndRoutes(world, {
    kingdomCount: 2,
    includeDisputed: true,
    settlementCount: 6,
    wildernessSiteCount: 0,
    regenerateTerritories: true,
    regenerateSettlements: true,
    regenerateRoutes: true,
    seed: 'aldermere-101-politics',
  });
  const countries = polPreview.territories.filter((t) => t.kind === 'country');
  const disputed = polPreview.territories.find((t) => t.kind === 'disputed');
  const genOak =
    countries.find((t) => pointInPolygons(oakhavenWorldPt.x, oakhavenWorldPt.y, t.polygons)) ||
    countries[0];
  const genOther = countries.find((t) => t !== genOak) || disputed || polPreview.territories[1];

  const oakhavenRealm = createTerritory({
    id: 'terr_oakhaven',
    name: 'Kingdom of Oakhaven',
    kind: 'country',
    colorHint: REALM_COLORS[2], // Emerald
    realization: REALIZATION.REALIZED,
    persistence: PERSISTENCE.ESTABLISHED,
    polygons: genOak?.polygons || [],
    transform: genOak?.transform || { parentId: mainLand.id, anchorType: 'landmass', x: -120, y: 30, bounds: { width: 420, height: 320 } },
    borderAttachments: genOak?.borderAttachments?.length
      ? genOak.borderAttachments
      : [{ id: 'att_river_1', featureType: 'river', featureId: world.worldGeo.rivers[0]?.id || 'riv_ashwater', status: 'attached' }],
  });

  const vaelmarsh = createTerritory({
    id: 'terr_vaelmarsh',
    name: 'Vaelmarsh Freeholds',
    kind: genOther?.kind || 'country',
    colorHint: REALM_COLORS[0], // Crimson
    patternHint: genOther?.kind === 'disputed' ? 'hatched' : 'solid',
    realization: REALIZATION.REALIZED,
    persistence: PERSISTENCE.ESTABLISHED,
    polygons: genOther?.polygons || [],
    borderAttachments: genOther?.borderAttachments || [],
    transform: genOther?.transform || { parentId: mainLand.id, anchorType: 'landmass', x: 160, y: -40, bounds: { width: 340, height: 260 } },
  });

  const oakhavenTown = createSettlement({
    id: 'set_oakhaven',
    name: 'Oakhaven Harbor',
    purpose: 'port',
    approxPopulation: 4200,
    realization: REALIZATION.REALIZED,
    persistence: PERSISTENCE.ESTABLISHED,
    tags: ['CAPITAL', 'PORT', 'FORTIFIED'],
    fields: { wealth: 'prosperous', primaryExport: 'timber' },
    transform: { parentId: mainLand.id, anchorType: 'landmass', x: coastalPt.x, y: coastalPt.y, bounds: { width: 220, height: 180 } },
  });

  const redfordStub = createSettlement({
    id: 'set_redford',
    name: 'Redford Crossing',
    purpose: 'village',
    approxPopulation: 320,
    realization: REALIZATION.STUB,
    persistence: PERSISTENCE.ESTABLISHED,
    tags: ['BRIDGE_CROSSING'],
    transform: { parentId: mainLand.id, anchorType: 'landmass', x: redfordPt.x, y: redfordPt.y, bounds: { width: 60, height: 60 } },
  });

  // Include generated interior settlements from polPreview so neither realm is empty
  const extraSettlements = (polPreview.settlements || [])
    .filter((s) => {
      const lx = (s.transform?.x || 0) + (mainLand.transform?.x || 0);
      const ly = (s.transform?.y || 0) + (mainLand.transform?.y || 0);
      const nearOak = Math.hypot(lx - oakhavenWorldPt.x, ly - oakhavenWorldPt.y) < 90;
      const nearRed = Math.hypot(lx - redfordWorldPt.x, ly - redfordWorldPt.y) < 90;
      return !nearOak && !nearRed;
    })
    .slice(0, 4)
    .map((s) => ({ ...s, persistence: PERSISTENCE.ESTABLISHED }));

  const roadGeom = computeTerrainRoute(world, oakhavenWorldPt, redfordWorldPt, { allowFerry: true });
  const roadMid = roadGeom.waypoints[Math.floor(roadGeom.waypoints.length / 2)] || oakhavenWorldPt;
  const kingsRoad = createRoute({
    id: 'route_kings_way',
    name: 'Old Ashwater Road',
    roadClass: 'Regional highway',
    fromId: oakhavenTown.id,
    toId: redfordStub.id,
    waypoints: roadGeom.waypoints,
    crossings: roadGeom.crossings.length
      ? roadGeom.crossings
      : [{ type: 'bridge', x: Math.round(roadMid.x), y: Math.round(roadMid.y), featureId: world.worldGeo.rivers[0]?.id || 'riv_ashwater' }],
    realization: REALIZATION.REALIZED,
    persistence: PERSISTENCE.ESTABLISHED,
    transform: { parentId: null, anchorType: 'world', x: Math.round(roadMid.x), y: Math.round(roadMid.y), bounds: { width: 40, height: 40 } },
  });

  // Connect extra sample settlements to the road network
  const extraRoutes = [];
  if (extraSettlements.length > 0) {
    const firstExtra = extraSettlements[0];
    const exPt = {
      x: (firstExtra.transform.parentId === mainLand.id ? mainLand.transform.x : 0) + firstExtra.transform.x,
      y: (firstExtra.transform.parentId === mainLand.id ? mainLand.transform.y : 0) + firstExtra.transform.y,
    };
    const rGeom = computeTerrainRoute(world, oakhavenWorldPt, exPt, { allowFerry: true });
    const mid = rGeom.waypoints[Math.floor(rGeom.waypoints.length / 2)] || exPt;
    extraRoutes.push(
      createRoute({
        id: 'route_realm_spur',
        name: 'Highreach Post Road',
        roadClass: 'Regional highway',
        fromId: oakhavenTown.id,
        toId: firstExtra.id,
        waypoints: rGeom.waypoints,
        crossings: rGeom.crossings,
        realization: REALIZATION.REALIZED,
        persistence: PERSISTENCE.ESTABLISHED,
        transform: { parentId: null, anchorType: 'world', x: Math.round(mid.x), y: Math.round(mid.y), bounds: { width: 40, height: 40 } },
      })
    );
  }

  const rustyAnchor = createSite({
    id: 'site_rusty_anchor',
    name: 'The Rusty Anchor',
    siteArchetype: 'building',
    category: 'commercial',
    realization: REALIZATION.DETAILED,
    persistence: PERSISTENCE.PROTECTED,
    protectedFields: ['name', 'category', 'knowledge.gmNotes'],
    transform: { parentId: oakhavenTown.id, anchorType: 'settlement', x: -35, y: 20, rotation: 15, bounds: { width: 40, height: 30 } },
    knowledge: {
      gmOnly: false,
      revealed: true,
      gmNotes: 'Smuggler cellar hatch hidden beneath the hearth.',
    },
    floors: [
      {
        id: 'flr_anchor_0',
        levelIndex: 0,
        name: 'Taproom',
        rooms: [
          { id: 'room_taproom', name: 'Common Room', function: 'trade', bounds: { x: 0, y: 0, width: 30, height: 20 } },
          { id: 'room_pantry', name: 'Cellar Larder', function: 'storage', bounds: { x: 30, y: 0, width: 10, height: 20 } },
        ],
        connectors: [{ id: 'conn_cellar', type: 'trapdoor', x: 34, y: 12, targetFloorId: 'flr_anchor_0', hidden: true }],
        fogCells: [],
      },
    ],
  });

  const sunkenVault = createSite({
    id: 'site_sunken_vault',
    name: 'Sunken Tide Vault',
    siteArchetype: 'dungeon',
    category: 'civic',
    realization: REALIZATION.STUB,
    persistence: PERSISTENCE.ESTABLISHED,
    transform: { parentId: mainLand.id, anchorType: 'wilderness', x: vaultPt.x, y: vaultPt.y, bounds: { width: 90, height: 90 } },
    knowledge: {
      gmOnly: false,
      revealed: false,
      playerLabel: 'Flooded Sea Cave',
      gmNotes: 'Contains an ancient lighthouse signal crystal.',
    },
    floors: [
      { id: 'flr_vault_0', levelIndex: 0, name: 'Upper Grotto', rooms: [], connectors: [], fogCells: ['0,0'] },
      { id: 'flr_vault_1', levelIndex: -1, name: 'Drowned Sanctum', rooms: [], connectors: [], fogCells: ['0,0'] },
    ],
  });

  const barCounter = createFurnishing({
    id: 'furn_anchor_bar',
    name: 'Oak Taproom Counter',
    kind: 'counter',
    floorId: 'flr_anchor_0',
    roomId: 'room_taproom',
    realization: REALIZATION.REALIZED,
    persistence: PERSISTENCE.ESTABLISHED,
    transform: { parentId: rustyAnchor.id, anchorType: 'site', x: -6, y: 4, bounds: { width: 12, height: 4 } },
  });

  const cellarLarder = createContainer({
    id: 'cont_anchor_larder',
    name: 'Cellar Spice Crate',
    containerType: 'crate',
    floorId: 'flr_anchor_0',
    roomId: 'room_pantry',
    realization: REALIZATION.STUB,
    persistence: PERSISTENCE.ESTABLISHED,
    searched: false,
    contents: [],
    potential: {
      context: 'tavern_larder',
      wealthTier: 'modest',
      constraints: ['dry_goods', 'smuggler_chance_low'],
    },
    transform: { parentId: rustyAnchor.id, anchorType: 'site', x: 14, y: -4, bounds: { width: 5, height: 5 } },
  });

  const guardStat = createStatBlock({
    id: 'stat_town_guard',
    name: 'Harbor Watch Guard',
    archetype: 'guard',
    ac: 16,
    hp: 11,
    speed: '30 ft.',
    abilities: { str: 13, dex: 12, con: 12, int: 10, wis: 11, cha: 10 },
    actions: [{ name: 'Spear', bonus: '+3', damage: '1d6+1', note: 'Melee or Thrown' }],
    realization: REALIZATION.REALIZED,
    persistence: PERSISTENCE.ESTABLISHED,
  });

  const garrick = createActor({
    id: 'npc_garrick',
    name: 'Garrick Thorne',
    role: 'Quartermaster',
    ancestry: 'Human',
    ageGroup: 'Adult',
    statBlockId: guardStat.id,
    realization: REALIZATION.REALIZED,
    persistence: PERSISTENCE.PROTECTED,
    protectedFields: ['name', 'activeOverride'],
    transform: { parentId: rustyAnchor.id, anchorType: 'site', x: 0, y: 0, bounds: { width: 5, height: 5 } },
    knowledge: {
      gmOnly: false,
      revealed: true,
      playerLabel: 'Unknown Hooded Figure',
      gmNotes: 'Former harbor watch deserter tracking smugglers.',
    },
    routines: {
      Morning: [{ locationId: oakhavenTown.id, weight: 0.7 }],
      Day: [{ locationId: rustyAnchor.id, weight: 0.9 }],
      Evening: [{ locationId: rustyAnchor.id, weight: 1.0 }],
      Night: [{ locationId: oakhavenTown.id, weight: 1.0 }],
    },
    activeOverride: {
      kind: 'companion',
      label: 'Escorting party in Oakhaven',
      locationId: rustyAnchor.id,
    },
    relationships: [
      { targetId: null, kind: 'spouse', status: 'latent', note: 'Garrick is married (spouse unresolved).' },
    ],
  });

  const loreHook = createLoreNote({
    id: 'lore_smuggler_pact',
    name: 'Ashwater Smuggler Pact',
    category: 'secret',
    linkedEntityIds: [oakhavenTown.id, rustyAnchor.id],
    body: 'Lanterns hung twice at the Rusty Anchor signal low-tide skiffs from the Sunken Tide Vault.',
    realization: REALIZATION.REALIZED,
    persistence: PERSISTENCE.PROTECTED,
    protectedFields: ['body'],
    knowledge: { gmOnly: true, revealed: false, gmNotes: 'GM secret until party discovers ledger.' },
  });

  world.meta.campaignState.activeSettlementId = oakhavenTown.id;
  world.territories.push(oakhavenRealm, vaelmarsh);
  world.routes.push(kingsRoad, ...extraRoutes);
  world.settlements.push(oakhavenTown, redfordStub, ...extraSettlements);
  world.sites.push(rustyAnchor, sunkenVault);
  world.furnishings.push(barCounter);
  world.containers.push(cellarLarder);
  world.statBlocks.push(guardStat);
  world.actors.push(garrick);
  world.loreNotes.push(loreHook);

  return world;
}
