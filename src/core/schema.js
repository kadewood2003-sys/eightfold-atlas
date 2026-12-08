/**
 * Canonical bidirectional JSON world schema (Eightfold Atlas V2).
 * Shared identically by Eightfold-Atlas (Editor) and Eightfold-Campaign (Session View).
 */

import { createId } from './ids.js';
import { createTransform } from './transforms.js';

export const SCHEMA_VERSION = 'eightfold.world.v2';

export const REALIZATION = {
  STUB: 'stub',
  REALIZED: 'realized',
  DETAILED: 'detailed',
};

export const PERSISTENCE = {
  CANDIDATE: 'candidate',
  ESTABLISHED: 'established',
  PROTECTED: 'protected',
};

export const VALIDATION_OUTCOME = {
  VALID: 'VALID',
  IMPLAUSIBLE: 'IMPLAUSIBLE-BUT-ALLOWED',
  INVALID: 'STRUCTURALLY INVALID',
};

export const DAYPARTS = ['Morning', 'Day', 'Evening', 'Night'];

export const ROAD_CLASSES = ['Regional highway', 'Arterial', 'Collector', 'Local'];

export const BUILDING_CATEGORIES = ['housing', 'commercial', 'craft', 'civic'];

export const ENTITY_COLLECTIONS = [
  { key: 'landmasses', type: 'landmass', label: 'Landmasses & Regions' },
  { key: 'territories', type: 'territory', label: 'Political Territories' },
  { key: 'routes', type: 'route', label: 'Routes & Highways' },
  { key: 'settlements', type: 'settlement', label: 'Settlements' },
  { key: 'sites', type: 'site', label: 'Sites, Buildings & Dungeons' },
  { key: 'furnishings', type: 'furnishing', label: 'Furnishings' },
  { key: 'containers', type: 'container', label: 'Containers' },
  { key: 'actors', type: 'actor', label: 'NPCs & Actors' },
  { key: 'statBlocks', type: 'statBlock', label: 'Stat Blocks' },
  { key: 'loreNotes', type: 'loreNote', label: 'Lore & Notes' },
];

export function createEntityBase({
  id,
  prefix = 'ent',
  entityType,
  name = 'Unnamed',
  realization = REALIZATION.STUB,
  persistence = PERSISTENCE.ESTABLISHED,
  protectedFields = [],
  transform = null,
  knowledge = null,
  tags = [],
  fields = {},
  genParams = {},
} = {}) {
  return {
    id: id || createId(prefix),
    entityType,
    name,
    realization,
    persistence,
    protectedFields: Array.isArray(protectedFields) ? [...new Set(protectedFields)] : [],
    transform: createTransform(transform || {}),
    knowledge: {
      gmOnly: Boolean(knowledge?.gmOnly),
      revealed: knowledge?.revealed !== undefined ? Boolean(knowledge.revealed) : true,
      playerLabel: knowledge?.playerLabel ?? null,
      gmNotes: knowledge?.gmNotes ?? '',
      playerNotes: knowledge?.playerNotes ?? '',
    },
    tags: Array.isArray(tags) ? [...new Set(tags)] : [],
    fields: fields && typeof fields === 'object' ? { ...fields } : {},
    genParams: genParams && typeof genParams === 'object' ? { ...genParams } : {},
  };
}

export function createWorld({
  worldId,
  name = 'Untitled World',
  seed = 'eightfold-seed-1',
  width = 1600,
  height = 1000,
  activeDaypart = 'Day',
} = {}) {
  return {
    meta: {
      schemaVersion: SCHEMA_VERSION,
      worldId: worldId || createId('world'),
      name,
      seed,
      activeDaypart: DAYPARTS.includes(activeDaypart) ? activeDaypart : 'Day',
      campaignState: {
        activeSettlementId: null,
        presentationMode: false,
        reducedMotion: false,
        disableTextures: false,
        occupancyRollSeed: 1,
      },
      worldGenParams: {
        continentCount: 2,
        silhouetteStyle: 'mixed',
        landToOceanRatio: 0.36,
        coastlineIndentation: 0.6,
        bayDepth: 0.55,
        mountainProminence: 0.6,
        mountainTransition: 0.55,
        climateBand: 'mixed',
        temperature: 0.5,
        moisture: 0.55,
        riverAbundance: 0.6,
        inlandLakes: 0.45,
        disallowedBiomes: [],
        generateKingdoms: false,
        kingdomCount: 3,
        includeDisputed: true,
      },
    },
    worldGeo: {
      width,
      height,
      cellSize: 4,
      gridCols: Math.round(width / 4),
      gridRows: Math.round(height / 4),
      // Authoritative terrain arrays populated during world generation/editing
      elevationGrid: [],
      waterMask: [],
      derivedBiomeGrid: [],
      biomeOverrides: {}, // cellIndex -> { biomeId, protected: true }
      protectedCells: {}, // cellIndex -> true (from manual Land/Sea or Elevation brushes)
      coastlines: [],
      rivers: [],
      lakes: [],
    },
    landmasses: [],
    territories: [],
    routes: [],
    settlements: [],
    sites: [],
    furnishings: [],
    containers: [],
    actors: [],
    statBlocks: [],
    loreNotes: [],
  };
}

export function createLandmass(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'land', entityType: 'landmass', ...opts }),
    polygon: opts.polygon || [],
  };
}

export function createTerritory(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'terr', entityType: 'territory', ...opts }),
    kind: opts.kind || 'country', // country | disputed | neutral | water
    colorHint: opts.colorHint || '#8a6b3e',
    patternHint: opts.patternHint || 'solid',
    polygons: opts.polygons || [],
    borderAttachments: opts.borderAttachments || [], // [{ id, featureType: 'river'|'coast'|'ridge'|'open', featureId, status: 'attached'|'needs_review' }]
  };
}

export function createRoute(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'route', entityType: 'route', ...opts }),
    roadClass: ROAD_CLASSES.includes(opts.roadClass) ? opts.roadClass : 'Regional highway',
    fromId: opts.fromId || null,
    toId: opts.toId || null,
    waypoints: opts.waypoints || [],
    crossings: opts.crossings || [], // [{ type: 'bridge'|'ferry'|'pass', x, y, featureId }]
  };
}

export function createSettlement(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'set', entityType: 'settlement', ...opts }),
    approxPopulation: Number(opts.approxPopulation) || 0,
    purpose: opts.purpose || 'town', // village | town | city | port | fortress
    districts: opts.districts || [],
    streets: opts.streets || [],
    ambientMix: opts.ambientMix || { guardRatio: 0.08, artisanRatio: 0.25, merchantRatio: 0.15 },
  };
}

export function createSite(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'site', entityType: 'site', ...opts }),
    siteArchetype: opts.siteArchetype || 'building', // building | castle | ruin | cave | dungeon | landmark
    category: BUILDING_CATEGORIES.includes(opts.category) ? opts.category : 'housing',
    footprint: opts.footprint || { shape: 'rect', width: 30, height: 24 },
    roofVisible: opts.roofVisible !== undefined ? Boolean(opts.roofVisible) : true,
    darkFilter: Boolean(opts.darkFilter),
    gridSizeFt: 5,
    floors: opts.floors || [
      {
        id: createId('flr'),
        levelIndex: 0,
        name: 'Ground Floor',
        rooms: [],
        connectors: [],
        fogCells: [],
      },
    ],
  };
}

export function createFurnishing(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'furn', entityType: 'furnishing', ...opts }),
    kind: opts.kind || 'table',
    floorId: opts.floorId || null,
    roomId: opts.roomId || null,
  };
}

export function createContainer(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'cont', entityType: 'container', ...opts }),
    containerType: opts.containerType || 'chest',
    floorId: opts.floorId || null,
    roomId: opts.roomId || null,
    potential: {
      context: opts.potential?.context || 'household',
      wealthTier: opts.potential?.wealthTier || 'modest',
      constraints: opts.potential?.constraints || [],
    },
    searched: Boolean(opts.searched),
    contents: Array.isArray(opts.contents) ? opts.contents : [],
  };
}

export function createActor(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'npc', entityType: 'actor', ...opts }),
    role: opts.role || 'Citizen',
    ancestry: opts.ancestry || 'Human',
    ageGroup: opts.ageGroup || 'Adult',
    householdId: opts.householdId || null,
    workplaceId: opts.workplaceId || null,
    statBlockId: opts.statBlockId || null,
    routines: opts.routines || {
      Morning: [],
      Day: [],
      Evening: [],
      Night: [],
    },
    activeOverride: opts.activeOverride || null, // { kind: 'prisoner'|'companion'|'event', label, locationId }
    relationships: opts.relationships || [], // [{ targetId, kind, status: 'established'|'latent', note }]
  };
}

export function createStatBlock(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'stat', entityType: 'statBlock', ...opts }),
    archetype: opts.archetype || 'commoner',
    ac: Number(opts.ac) || 10,
    hp: Number(opts.hp) || 4,
    speed: opts.speed || '30 ft.',
    abilities: opts.abilities || { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    actions: opts.actions || [{ name: 'Club', bonus: '+2', damage: '1d4', note: 'Melee' }],
  };
}

export function createLoreNote(opts = {}) {
  return {
    ...createEntityBase({ prefix: 'lore', entityType: 'loreNote', ...opts }),
    category: opts.category || 'fact', // fact | secret | history | hook
    linkedEntityIds: opts.linkedEntityIds || [],
    body: opts.body || '',
  };
}

export function listAllEntities(world) {
  const result = [];
  for (const col of ENTITY_COLLECTIONS) {
    const items = world?.[col.key];
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      result.push({ collectionKey: col.key, label: col.label, entity: item });
    }
  }
  return result;
}

export function findEntityRef(world, entityId) {
  for (const col of ENTITY_COLLECTIONS) {
    const items = world?.[col.key];
    if (!Array.isArray(items)) continue;
    const index = items.findIndex((e) => e.id === entityId);
    if (index !== -1) {
      return { collectionKey: col.key, index, entity: items[index] };
    }
  }
  return null;
}
