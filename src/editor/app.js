/**
 * Eightfold-Atlas.html — World Editor (V2 Plain-Language Interface & Progressive Disclosure)
 */

import { BIOMES, PAINTABLE_BIOMES, deriveClimateAndBiomes } from '../gen/climateBiome.js';
import { generateWorldGeography } from '../gen/worldGen.js';
import {
  REALM_COLORS,
  applyTerritoryBrush,
  applyWorldGenPoliticsOption,
  deleteTerritory,
  generatePoliticsAndRoutes,
} from '../gen/politicsGen.js';
import { computeTerrainRoute, detectBorderAttachments } from '../gen/routePathing.js';
import {
  PERSISTENCE,
  REALIZATION,
  createRoute,
  createSettlement,
  createSite,
  createTerritory,
} from '../core/schema.js';
import { createId } from '../core/ids.js';
import { createSampleWorld } from '../core/sampleWorld.js';
import {
  applyAuthorEdit,
  cancelCandidatePreview,
  cloneWorld,
  commitCandidatePreview,
  createCandidatePreview,
  protectFields,
} from '../core/persistence.js';
import { applySafeRepair, validateWorld } from '../core/validation.js';
import { previewStructuredPatch } from '../core/patch.js';
import { buildEntityIndex, localToWorld, worldToLocal } from '../core/transforms.js';
import { WorldCanvasController } from '../render/worldCanvas.js';
import { openWorldGenModal } from './worldGenModal.js';
import { openPoliticsGenModal } from './politicsModal.js';
import { applyTerrainBrush, inspectTerrainAt } from './terrainTools.js';
import {
  el,
  openJsonModal,
  renderDirectory,
  renderPreviewBar,
  renderValidationBanner,
  triggerExportModal,
} from '../ui/sharedShell.js';
import { renderContextualInspector } from '../ui/inspector.js';

const BRUSH_SIZES = [
  [2, 'Tiny'],
  [4, 'Small'],
  [6, 'Medium'],
  [10, 'Large'],
  [16, 'Huge'],
];

const state = {
  world: createSampleWorld(),
  preview: null,
  lastGenParams: null,
  lastPoliticsParams: null,
  lastPreserveProtected: true,
  selectedId: 'set_oakhaven',
  searchQuery: '',
  leftCollapsed: false,
  moreMenuOpen: false,
  toolGroup: 'select', // 'select' | 'terrain' | 'regions'
  toolMode: 'select', // 'select' | 'land_sea' | 'elevation' | 'biome' | 'blend' | 'place_settlement' | 'place_site' | 'draw_route' | 'draw_territory' | 'edit_shape'
  brushMode: 'raise', // 'raise' | 'carve'
  brushRadius: 6,
  paintBiomeId: 'forest',
  showProtectedOverlay: false,
  hoverTerrain: null,
  sidebarsFaded: false,
  lastStatus: 'Ready to edit.',
};

let canvasEl = null;
let mapCtrl = null;
let fadeTimer = null;
let directoryScrollEl = null;

function activeWorld() {
  return state.preview ? state.preview.candidateWorld : state.world;
}

function resetSidebarFadeTimer() {
  if (state.sidebarsFaded) {
    state.sidebarsFaded = false;
    updateFadeClasses();
  }
  if (fadeTimer) clearTimeout(fadeTimer);
  const atBroadZoom = !mapCtrl || mapCtrl.zoom <= 0.85;
  const busy =
    Boolean(state.preview) ||
    state.toolMode !== 'select' ||
    state.moreMenuOpen ||
    Boolean(document.querySelector('.modal-backdrop'));
  if (!atBroadZoom || busy) return;
  fadeTimer = setTimeout(() => {
    state.sidebarsFaded = true;
    updateFadeClasses();
  }, 5000);
}

function updateFadeClasses() {
  const left = document.querySelector('.sidebar-left');
  const right = document.querySelector('.sidebar-right');
  if (left) left.classList.toggle('sidebar-faded', state.sidebarsFaded);
  if (right) right.classList.toggle('sidebar-faded', state.sidebarsFaded);
}

function stageWorldGenPreview(params, { preserveProtected = true } = {}) {
  state.lastGenParams = { ...params };
  state.lastPoliticsParams = null;
  state.lastPreserveProtected = preserveProtected;
  let generated = generateWorldGeography(state.world, params, { preserveProtected });
  generated = applyWorldGenPoliticsOption(state.world, generated, params);

  const protCells = Object.keys(state.world.worldGeo.protectedCells || {}).length;
  const protBiomes = Object.keys(state.world.worldGeo.biomeOverrides || {}).length;
  const conflicts =
    preserveProtected && (protCells > 0 || protBiomes > 0)
      ? [{ entityId: 'worldGeo', entityName: 'Map Edits', field: 'overrides', reason: 'Preserved locked hand-painted terrain.' }]
      : [];

  state.preview = createCandidatePreview(state.world, generated, {
    summary: `New World (${params.continentCount} continent${params.continentCount > 1 ? 's' : ''}${params.generateKingdoms ? ' + Kingdoms' : ''})`,
    scope: 'world_geography',
    conflicts,
  });
  state.lastStatus = 'Preview ready — click Save & Keep to apply or Try Another.';
  render();
  mapCtrl?.fitWorld();
}

function stagePoliticsPreview(params) {
  state.lastPoliticsParams = { ...params };
  state.lastGenParams = null;
  const generated = generatePoliticsAndRoutes(state.world, params);
  const protCount = [
    ...(state.world.territories || []),
    ...(state.world.settlements || []),
    ...(state.world.routes || []),
    ...(state.world.sites || []),
  ].filter((e) => e.persistence === PERSISTENCE.PROTECTED).length;

  const conflicts =
    protCount > 0
      ? [{ entityId: 'politics', entityName: 'Locked Entities', field: '*', reason: `Preserved ${protCount} locked items.` }]
      : [];

  state.preview = createCandidatePreview(state.world, generated, {
    summary: `Regions (${params.kingdomCount} kingdoms, ${params.settlementCount} towns)`,
    scope: 'politics_routes',
    conflicts,
  });
  state.lastStatus = 'Region preview ready — click Save & Keep or Try Another.';
  render();
}

function findNearestLandmassFor(world, wx, wy) {
  let best = world.landmasses?.[0] || null;
  let bestD = Infinity;
  for (const lm of world.landmasses || []) {
    const d = Math.hypot(wx - (lm.transform?.x || 0), wy - (lm.transform?.y || 0));
    if (d < bestD) {
      bestD = d;
      best = lm;
    }
  }
  return best;
}

function ensureMapController() {
  if (!canvasEl) {
    canvasEl = document.createElement('canvas');
    canvasEl.className = 'world-map-canvas';
    mapCtrl = new WorldCanvasController(canvasEl, {
      isCampaign: false,
      onSelectEntity: (id) => {
        state.selectedId = id;
        state.moreMenuOpen = false;
        resetSidebarFadeTimer();
        render();
      },
      onHoverCell: (wx, wy) => {
        const info = inspectTerrainAt(activeWorld(), wx, wy);
        state.hoverTerrain = info;
        const readout = document.getElementById('terrain-hover-readout');
        if (readout) {
          readout.textContent = info
            ? `${BIOMES[info.biomeId]?.label || info.biomeId} • Elevation ${(info.elevation * 100).toFixed(0)}%${info.isBiomeOverride ? ' (Custom)' : info.isProtectedCell ? ' (Locked)' : ''}`
            : 'Open Sea';
        }
      },
      onBrushStroke: (wx, wy, { phase, shiftKey }) => {
        if (!['land_sea', 'elevation', 'biome', 'blend'].includes(state.toolMode)) return;
        const world = activeWorld();
        const effectiveMode = shiftKey ? 'carve' : state.brushMode;
        const res = applyTerrainBrush(world, {
          tool: state.toolMode,
          worldX: wx,
          worldY: wy,
          radiusCells: state.brushRadius,
          mode: effectiveMode,
          biomeId: state.paintBiomeId,
          recomputeTopology: phase === 'end',
        });
        if (res.changedCells > 0) {
          mapCtrl.markTerrainDirty();
        }
        if (phase === 'end') {
          const toolNames = {
            land_sea: 'Land / Sea',
            elevation: 'Mountains',
            biome: BIOMES[state.paintBiomeId]?.label || 'Terrain',
            blend: 'Smooth',
          };
          state.lastStatus = res.flaggedCount > 0
            ? `Updated map (${res.flaggedCount} border/road warning${res.flaggedCount > 1 ? 's' : ''} flagged).`
            : `Updated map with ${toolNames[state.toolMode] || 'brush'} (locked).`;
          render();
        }
      },
      onPlaceEntity: (kind, wx, wy) => {
        if (state.preview) {
          state.lastStatus = 'Save or discard your preview before placing new items.';
          render();
          return;
        }
        const next = cloneWorld(state.world);
        const lm = findNearestLandmassFor(next, wx, wy);
        const local = lm ? worldToLocal(next, lm.id, wx, wy) : { x: wx, y: wy };
        if (kind === 'settlement') {
          const s = createSettlement({
            id: createId('set'),
            name: `New Town ${next.settlements.length + 1}`,
            purpose: 'town',
            approxPopulation: 400,
            realization: REALIZATION.STUB,
            persistence: PERSISTENCE.PROTECTED,
            protectedFields: ['name', 'transform.x', 'transform.y'],
            transform: {
              parentId: lm?.id || null,
              anchorType: lm ? 'landmass' : 'world',
              x: Math.round(local.x),
              y: Math.round(local.y),
              bounds: { width: 60, height: 60 },
            },
          });
          next.settlements.push(s);
          state.world = next;
          state.selectedId = s.id;
          state.lastStatus = `Placed "${s.name}" (locked).`;
        } else {
          const site = createSite({
            id: createId('site'),
            name: `New Wilderness Site ${(next.sites?.length || 0) + 1}`,
            siteArchetype: 'ruin',
            category: 'civic',
            realization: REALIZATION.STUB,
            persistence: PERSISTENCE.PROTECTED,
            protectedFields: ['name', 'transform.x', 'transform.y'],
            transform: {
              parentId: lm?.id || null,
              anchorType: 'wilderness',
              x: Math.round(local.x),
              y: Math.round(local.y),
              bounds: { width: 70, height: 70 },
            },
          });
          next.sites.push(site);
          state.world = next;
          state.selectedId = site.id;
          state.lastStatus = `Placed "${site.name}" (locked).`;
        }
        state.toolMode = 'select';
        state.toolGroup = 'select';
        render();
      },
      onCreateRoute: (start, end) => {
        if (state.preview) {
          state.lastStatus = 'Save or discard your preview first.';
          render();
          return;
        }
        const next = cloneWorld(state.world);
        const { waypoints, crossings } = computeTerrainRoute(next, start, end, { allowFerry: true });
        const mid = waypoints[Math.floor(waypoints.length / 2)] || start;
        const route = createRoute({
          id: createId('route'),
          name: `Road ${(next.routes?.length || 0) + 1}`,
          roadClass: 'Regional highway',
          fromId: start.entityId || null,
          toId: end.entityId || null,
          waypoints,
          crossings,
          realization: REALIZATION.REALIZED,
          persistence: PERSISTENCE.PROTECTED,
          protectedFields: ['waypoints', 'fromId', 'toId'],
          transform: {
            parentId: null,
            anchorType: 'world',
            x: Math.round(mid.x),
            y: Math.round(mid.y),
            bounds: { width: 40, height: 40 },
          },
        });
        next.routes.push(route);
        state.world = next;
        state.selectedId = route.id;
        state.toolMode = 'select';
        state.toolGroup = 'select';
        state.lastStatus = `Added "${route.name}" (${crossings.length} crossing${crossings.length === 1 ? '' : 's'}).`;
        render();
      },
      onCreateTerritory: (pts) => {
        if (state.preview || pts.length < 3) return;
        const next = cloneWorld(state.world);
        let cx = 0;
        let cy = 0;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const p of pts) {
          cx += p.x;
          cy += p.y;
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
        cx /= pts.length;
        cy /= pts.length;
        const lm = findNearestLandmassFor(next, cx, cy);
        const local = lm ? worldToLocal(next, lm.id, cx, cy) : { x: cx, y: cy };
        const terr = createTerritory({
          id: createId('terr'),
          name: `New Kingdom ${(next.territories?.length || 0) + 1}`,
          kind: 'country',
          colorHint: REALM_COLORS[(next.territories?.length || 0) % REALM_COLORS.length],
          realization: REALIZATION.REALIZED,
          persistence: PERSISTENCE.PROTECTED,
          protectedFields: ['polygons', 'name'],
          polygons: [pts],
          borderAttachments: detectBorderAttachments(next, [pts]),
          transform: {
            parentId: lm?.id || null,
            anchorType: lm ? 'landmass' : 'world',
            x: Math.round(local.x),
            y: Math.round(local.y),
            bounds: { width: Math.round(maxX - minX), height: Math.round(maxY - minY) },
          },
        });
        next.territories.push(terr);
        state.world = next;
        state.selectedId = terr.id;
        state.toolMode = 'select';
        state.toolGroup = 'select';
        state.lastStatus = `Created "${terr.name}" (locked).`;
        render();
      },
      onMoveEntity: (id, wx, wy, phase) => {
        const w = activeWorld();
        const idx = buildEntityIndex(w);
        const ent = idx.get(id);
        if (!ent) return;
        const parentId = ent.transform?.parentId;
        const local = parentId ? worldToLocal(w, parentId, wx, wy, idx) : { x: wx, y: wy };
        ent.transform.x = Math.round(local.x);
        ent.transform.y = Math.round(local.y);
        if (phase === 'end') {
          protectFields(ent, ['transform.x', 'transform.y']);
          state.lastStatus = `Moved "${ent.name}" (locked).`;
          render();
        }
      },
      onEditVertex: (id, ringIdx, ptIdx, wx, wy, phase) => {
        const w = activeWorld();
        const idx = buildEntityIndex(w);
        const ent = idx.get(id);
        if (!ent) return;
        if (ent.entityType === 'territory' && ent.polygons?.[ringIdx]?.[ptIdx]) {
          ent.polygons[ringIdx][ptIdx] = { x: Math.round(wx), y: Math.round(wy) };
          if (phase === 'end') {
            protectFields(ent, ['polygons']);
            state.lastStatus = `Updated border of "${ent.name}" (locked).`;
            render();
          }
        } else if (ent.entityType === 'route' && ent.waypoints?.[ptIdx]) {
          ent.waypoints[ptIdx] = { x: Math.round(wx), y: Math.round(wy) };
          if (phase === 'end') {
            protectFields(ent, ['waypoints']);
            state.lastStatus = `Updated path of "${ent.name}" (locked).`;
            render();
          }
        }
      },
      onInsertVertex: (id, ringIdx, insertIdx, pt) => {
        const next = cloneWorld(activeWorld());
        const idx = buildEntityIndex(next);
        const ent = idx.get(id);
        if (!ent) return;
        if (ent.entityType === 'territory' && ent.polygons?.[ringIdx]) {
          ent.polygons[ringIdx].splice(insertIdx, 0, { x: pt.x, y: pt.y });
          protectFields(ent, ['polygons']);
        } else if (ent.entityType === 'route' && ent.waypoints) {
          ent.waypoints.splice(insertIdx, 0, { x: pt.x, y: pt.y });
          protectFields(ent, ['waypoints']);
        }
        if (state.preview) state.preview.candidateWorld = next;
        else state.world = next;
        state.lastStatus = `Inserted shape vertex on "${ent.name}".`;
        render();
      },
      onTerritoryBrush: (wx, wy, { mode, phase }) => {
        if (state.preview) {
          if (phase === 'end') {
            state.lastStatus = 'Save or discard your preview before editing territories.';
            render();
          }
          return;
        }
        const world = activeWorld();
        const targetId =
          mode === 'paint'
            ? (world.territories.find((t) => t.id === state.selectedId)?.id || world.territories[0]?.id || null)
            : (world.territories.find((t) => t.id === state.selectedId)?.id || null);

        if (mode === 'paint' && !targetId) {
          if (phase === 'end') {
            state.lastStatus = 'Use "Draw New" to create a territory first, then Reshape / Paint it.';
            render();
          }
          return;
        }

        const res = applyTerritoryBrush(world, {
          mode,
          territoryId: targetId,
          worldX: wx,
          worldY: wy,
          radiusCells: state.brushRadius,
        });
        if (res.changed) {
          if (res.deletedIds.includes(state.selectedId)) {
            state.selectedId = world.territories[0]?.id || world.settlements[0]?.id || null;
          }
          mapCtrl.render();
        }
        if (phase === 'end') {
          state.lastStatus =
            res.deletedIds.length > 0
              ? 'Erased territory coverage cleanly (terrain & towns untouched).'
              : res.changed
                ? mode === 'paint'
                  ? 'Reshaped territory boundary (locked).'
                  : 'Erased territory coverage (locked).'
                : mode === 'paint'
                  ? 'Paint over land adjacent to the selected territory.'
                  : 'Brush over a territory to erase coverage.';
          render();
        }
      },
      onDraftChange: () => {
        if (mapCtrl?.draftTerritoryPoints?.length === 3 || mapCtrl?.draftTerritoryPoints?.length === 1) {
          render();
        }
      },
      onViewChange: () => {
        resetSidebarFadeTimer();
      },
    });
  }
}

function openPatchPreviewModal() {
  const backdrop = el('div', { className: 'modal-backdrop' });
  const textarea = el('textarea', { rows: 12 });
  textarea.value = JSON.stringify(
    {
      summary: 'External World Edit',
      operations: [
        {
          op: 'updateFields',
          entityId: 'set_redford',
          fields: { realization: 'realized', approxPopulation: 480 },
        },
      ],
    },
    null,
    2
  );
  const errEl = el('div', { style: 'color:#ffd4d4;font-size:12px;margin-top:6px;' });
  const close = () => backdrop.remove();

  backdrop.appendChild(
    el('div', { className: 'modal-card' }, [
      el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;' }, [
        el('strong', { textContent: 'Import Edit Patch' }),
        el('button', { textContent: 'Close', onClick: close }),
      ]),
      el('p', {
        className: 'muted',
        textContent: 'Paste a world edit patch to preview it safely before saving.',
      }),
      textarea,
      errEl,
      el('div', { style: 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px;' }, [
        el('button', {
          className: 'primary',
          textContent: 'Preview Changes',
          onClick: () => {
            try {
              state.preview = previewStructuredPatch(state.world, JSON.parse(textarea.value));
              state.lastStatus = 'Patch preview ready.';
              close();
              render();
            } catch (err) {
              errEl.textContent = err.message;
            }
          },
        }),
      ]),
    ])
  );
  document.body.appendChild(backdrop);
}

function renderToolSubmenu() {
  if (state.toolGroup === 'terrain') {
    const brushTabs = [
      ['land_sea', 'Land / Sea'],
      ['elevation', 'Mountains'],
      ['biome', 'Biome'],
      ['blend', 'Smooth'],
    ].map(([mode, label]) =>
      el('button', {
        className: state.toolMode === mode ? 'active-tool' : '',
        textContent: label,
        onClick: () => {
          state.toolMode = mode;
          mapCtrl?.clearDrafts();
          render();
        },
      })
    );

    const controls = [...brushTabs];
    if (state.toolMode === 'land_sea' || state.toolMode === 'elevation') {
      const raiseLabel = state.toolMode === 'land_sea' ? 'Raise Land' : 'Raise Peak';
      const carveLabel = state.toolMode === 'land_sea' ? 'Carve Sea' : 'Carve Valley';
      controls.push(
        el('button', {
          className: state.brushMode === 'raise' ? 'active-tool' : '',
          textContent: raiseLabel,
          onClick: () => {
            state.brushMode = 'raise';
            render();
          },
        }),
        el('button', {
          className: state.brushMode === 'carve' ? 'active-tool' : '',
          textContent: carveLabel,
          onClick: () => {
            state.brushMode = 'carve';
            render();
          },
        })
      );
    }

    if (state.toolMode === 'biome') {
      const sel = el(
        'select',
        {
          style: 'width:auto;',
          onChange: (e) => {
            state.paintBiomeId = e.target.value;
          },
        },
        PAINTABLE_BIOMES.map((bId) => {
          const opt = el('option', { value: bId, textContent: BIOMES[bId]?.label || bId });
          if (state.paintBiomeId === bId) opt.selected = true;
          return opt;
        })
      );
      controls.push(el('span', { className: 'muted', textContent: 'Paint:' }), sel);
    }

    const sizeSel = el(
      'select',
      {
        style: 'width:auto;',
        onChange: (e) => {
          state.brushRadius = Number(e.target.value);
          mapCtrl.brushRadiusCells = state.brushRadius;
          mapCtrl.render();
        },
      },
      BRUSH_SIZES.map(([val, lbl]) => {
        const opt = el('option', { value: String(val), textContent: `Brush: ${lbl}` });
        if (state.brushRadius === val) opt.selected = true;
        return opt;
      })
    );

    const protChk = el('input', {
      type: 'checkbox',
      checked: state.showProtectedOverlay,
      style: 'width:auto;',
      onChange: (e) => {
        state.showProtectedOverlay = e.target.checked;
        mapCtrl.showProtectedOverlay = state.showProtectedOverlay;
        mapCtrl.render();
      },
    });

    controls.push(
      sizeSel,
      el('label', { style: 'display:inline-flex;align-items:center;gap:5px;font-size:12px;' }, [
        protChk,
        el('span', { textContent: 'Highlight Locks' }),
      ])
    );

    return el('div', { className: 'tool-submenu' }, controls);
  }

  if (state.toolGroup === 'territory') {
    const terrTools = [
      ['draw_territory', 'Draw New'],
      ['paint_territory', 'Reshape / Paint'],
      ['erase_territory', 'Erase'],
      ['edit_shape', 'Edit Vertices'],
    ].map(([mode, label]) =>
      el('button', {
        className: state.toolMode === mode ? 'active-tool' : '',
        textContent: label,
        onClick: () => {
          state.toolMode = mode;
          mapCtrl?.clearDrafts();
          const hints = {
            draw_territory: 'Click points on the map to outline a new kingdom, then double-click or Finish.',
            paint_territory: 'Select a kingdom and drag to expand or reshape its borders over land.',
            erase_territory: 'Drag over any territory to erase coverage without harming terrain or towns.',
            edit_shape: 'Select a territory and drag vertices or click blue midpoints to refine.',
          };
          state.lastStatus = hints[mode] || 'Ready.';
          render();
        },
      })
    );

    const controls = [...terrTools];
    if (state.toolMode === 'paint_territory' || state.toolMode === 'erase_territory') {
      const sizeSel = el(
        'select',
        {
          style: 'width:auto;',
          onChange: (e) => {
            state.brushRadius = Number(e.target.value);
            mapCtrl.brushRadiusCells = state.brushRadius;
            mapCtrl.render();
          },
        },
        BRUSH_SIZES.map(([val, lbl]) => {
          const opt = el('option', { value: String(val), textContent: `Brush: ${lbl}` });
          if (state.brushRadius === val) opt.selected = true;
          return opt;
        })
      );
      controls.push(sizeSel);
    }

    if (state.toolMode === 'draw_territory' && mapCtrl?.draftTerritoryPoints?.length >= 3) {
      controls.push(
        el('button', {
          className: 'primary',
          textContent: 'Finish Kingdom',
          onClick: () => mapCtrl.finishDraftTerritory(),
        })
      );
    }

    return el('div', { className: 'tool-submenu' }, controls);
  }

  if (state.toolGroup === 'regions') {
    const regionTools = [
      ['place_settlement', 'Add Town'],
      ['place_site', 'Add Site'],
      ['draw_route', 'Add Road'],
      ['edit_shape', 'Edit Shape'],
    ].map(([mode, label]) =>
      el('button', {
        className: state.toolMode === mode ? 'active-tool' : '',
        textContent: label,
        onClick: () => {
          state.toolMode = mode;
          mapCtrl?.clearDrafts();
          const hints = {
            place_settlement: 'Click on the map to place a new settlement anchor.',
            place_site: 'Click on the map to place a wilderness ruin, cave, or dungeon.',
            draw_route: 'Click start town/point, then click destination to path a road.',
            edit_shape: 'Select a town, road, or kingdom and drag points or click blue midpoints.',
          };
          state.lastStatus = hints[mode] || 'Ready.';
          render();
        },
      })
    );

    const controls = [
      el('button', {
        className: 'primary',
        textContent: 'Populate Regions...',
        onClick: () => {
          openPoliticsGenModal({
            currentWorld: activeWorld(),
            onPreviewPolitics: (params) => stagePoliticsPreview(params),
          });
        },
      }),
      ...regionTools,
    ];

    return el('div', { className: 'tool-submenu' }, controls);
  }

  return null;
}

function render() {
  ensureMapController();
  const root = document.getElementById('app');
  const prevDirScroll = directoryScrollEl ? directoryScrollEl.scrollTop : 0;
  root.innerHTML = '';
  document.body.className = '';

  const world = activeWorld();
  const validation = state.preview ? state.preview.validation : validateWorld(world);
  const index = buildEntityIndex(world);
  const selectedEntity = index.get(state.selectedId) || world.settlements[0] || world.landmasses[0] || null;
  if (selectedEntity && selectedEntity.id !== state.selectedId) {
    state.selectedId = selectedEntity.id;
  }

  const appShell = el('div', { className: 'app-root' });

  appShell.appendChild(
    el('header', { className: 'topbar' }, [
      el('div', { className: 'brand' }, [
        el('span', { textContent: 'Eightfold Atlas' }),
        el('span', { className: 'surface-pill', textContent: 'World Editor' }),
        el('span', { className: 'muted', textContent: world.meta.name }),
      ]),
      el('div', { className: 'muted', style: 'font-size:12px;', textContent: state.lastStatus }),
    ])
  );

  const previewBar = renderPreviewBar(state.preview, {
    onTryAnother: state.lastGenParams
      ? () => {
          const nextSeed = `seed-${Math.floor(Math.random() * 900000 + 100000)}`;
          stageWorldGenPreview(
            { ...state.lastGenParams, seed: nextSeed },
            { preserveProtected: state.lastPreserveProtected }
          );
        }
      : state.lastPoliticsParams
        ? () => {
            const nextSeed = `reg-${Math.floor(Math.random() * 900000 + 100000)}`;
            stagePoliticsPreview({ ...state.lastPoliticsParams, seed: nextSeed });
          }
        : null,
    onCancel: () => {
      state.world = cancelCandidatePreview(state.preview) || state.world;
      state.preview = null;
      state.lastStatus = 'Preview discarded.';
      render();
      mapCtrl?.markTerrainDirty();
    },
    onSaveKeep: () => {
      const res = commitCandidatePreview(state.preview);
      if (res.committed) {
        state.world = res.world;
        state.preview = null;
        state.lastStatus = 'Changes saved to world.';
      } else {
        state.lastStatus = res.error;
      }
      render();
      mapCtrl?.markTerrainDirty();
    },
  });
  if (previewBar) appShell.appendChild(previewBar);

  const workspace = el('div', { className: 'workspace' });

  const dirNode = renderDirectory({
    world,
    selectedId: state.selectedId,
    searchQuery: state.searchQuery,
    onSelect: (id) => {
      state.selectedId = id;
      state.moreMenuOpen = false;
      const pt = localToWorld(world, id, 0, 0, index);
      render();
      if (pt && (pt.x !== 0 || pt.y !== 0)) {
        mapCtrl?.focusPoint(pt.x, pt.y);
      }
    },
    onSearchChange: (q) => {
      state.searchQuery = q;
      render();
    },
  });
  directoryScrollEl = dirNode;

  workspace.appendChild(
    el('aside', { className: `sidebar-left ${state.leftCollapsed ? 'collapsed' : ''}` }, [
      el('div', { className: 'sidebar-header' }, [
        el('span', { className: 'sidebar-title-text', textContent: 'World Directory' }),
        el('button', {
          textContent: state.leftCollapsed ? '»' : '«',
          title: 'Collapse or expand directory',
          onClick: () => {
            state.leftCollapsed = !state.leftCollapsed;
            render();
          },
        }),
      ]),
      dirNode,
    ])
  );

  const mapWrap = el('div', { className: 'map-canvas-wrap' }, [canvasEl]);
  if (validation.outcome !== 'VALID') {
    mapWrap.appendChild(
      el('div', { className: 'map-hud-top' }, [
        renderValidationBanner(validation, {
          onRepair: (issue) => {
            const repaired = applySafeRepair(world, issue);
            if (state.preview) {
              state.preview.candidateWorld = repaired;
              state.preview.validation = validateWorld(repaired);
            } else {
              state.world = repaired;
            }
            state.lastStatus = `Fixed: ${issue.repairAction.label}`;
            render();
          },
        }),
      ])
    );
  }

  mapWrap.appendChild(
    el('div', { id: 'terrain-hover-readout', className: 'map-hud-bottom-right', textContent: 'Scroll to zoom • Drag to move' })
  );

  const subMenu = renderToolSubmenu();

  const moreBar = state.moreMenuOpen
    ? el('div', { className: 'more-menu-bar' }, [
        el('button', {
          textContent: 'Load World File...',
          onClick: () => {
            state.moreMenuOpen = false;
            openJsonModal({
              title: 'Load World File',
              onImport: (importedWorld) => {
                state.world = importedWorld;
                state.preview = null;
                state.selectedId = importedWorld.settlements[0]?.id || importedWorld.landmasses[0]?.id || null;
                state.lastStatus = `Loaded "${importedWorld.meta.name}".`;
                render();
                mapCtrl?.fitWorld();
              },
            });
          },
        }),
        el('button', {
          textContent: 'Save / Share File...',
          onClick: () => {
            state.moreMenuOpen = false;
            triggerExportModal(world);
          },
        }),
        el('button', {
          textContent: 'Import Edit Patch...',
          onClick: () => {
            state.moreMenuOpen = false;
            openPatchPreviewModal();
          },
        }),
      ])
    : null;

  const toolbar = el('div', { className: 'floating-toolbar' }, [
    el('button', {
      className: 'primary',
      textContent: 'New World',
      onClick: () => {
        state.moreMenuOpen = false;
        openWorldGenModal({
          currentWorld: activeWorld(),
          onPreviewWorld: (params, opts) => stageWorldGenPreview(params, opts),
        });
      },
    }),
    el('button', {
      className: state.toolGroup === 'select' ? 'active-tool' : '',
      textContent: 'Select',
      onClick: () => {
        state.toolGroup = 'select';
        state.toolMode = 'select';
        state.moreMenuOpen = false;
        mapCtrl?.clearDrafts();
        render();
      },
    }),
    el('button', {
      className: state.toolGroup === 'terrain' ? 'active-tool' : '',
      textContent: state.toolGroup === 'terrain' ? 'Terrain ▴' : 'Terrain ▾',
      onClick: () => {
        state.moreMenuOpen = false;
        if (state.toolGroup === 'terrain') {
          state.toolGroup = 'select';
          state.toolMode = 'select';
        } else {
          state.toolGroup = 'terrain';
          state.toolMode = 'land_sea';
        }
        mapCtrl?.clearDrafts();
        render();
      },
    }),
    el('button', {
      className: state.toolGroup === 'territory' ? 'active-tool' : '',
      textContent: state.toolGroup === 'territory' ? 'Territory ▴' : 'Territory ▾',
      onClick: () => {
        state.moreMenuOpen = false;
        if (state.toolGroup === 'territory') {
          state.toolGroup = 'select';
          state.toolMode = 'select';
        } else {
          state.toolGroup = 'territory';
          state.toolMode = 'draw_territory';
        }
        mapCtrl?.clearDrafts();
        render();
      },
    }),
    el('button', {
      className: state.toolGroup === 'regions' ? 'active-tool' : '',
      textContent: state.toolGroup === 'regions' ? 'Regions & Roads ▴' : 'Regions & Roads ▾',
      onClick: () => {
        state.moreMenuOpen = false;
        if (state.toolGroup === 'regions') {
          state.toolGroup = 'select';
          state.toolMode = 'select';
        } else {
          state.toolGroup = 'regions';
          state.toolMode = 'edit_shape';
        }
        mapCtrl?.clearDrafts();
        render();
      },
    }),
    el('button', {
      textContent: 'Fit Map',
      onClick: () => {
        state.moreMenuOpen = false;
        mapCtrl?.fitWorld();
      },
    }),
    el('button', {
      className: state.moreMenuOpen ? 'active-tool' : '',
      textContent: state.moreMenuOpen ? 'More ▴' : 'More ▾',
      onClick: () => {
        state.moreMenuOpen = !state.moreMenuOpen;
        render();
      },
    }),
  ]);

  mapWrap.appendChild(el('div', { className: 'floating-dock' }, [moreBar, subMenu, toolbar]));
  workspace.appendChild(el('main', { className: 'center-stage' }, [mapWrap]));

  const rightExtra = el(
    'details',
    { style: 'padding:8px 12px 12px;border-top:1px solid var(--border);' },
    [
      el('summary', { style: 'cursor:pointer;font-weight:600;font-size:12px;', textContent: 'Advanced Map Tools' }),
      el('div', { style: 'margin-top:8px;display:flex;flex-direction:column;gap:6px;' }, [
        el('button', {
          style: 'width:100%;',
          textContent: 'Generate Kingdoms & Territories...',
          onClick: () => {
            openPoliticsGenModal({
              currentWorld: activeWorld(),
              onPreviewPolitics: (params) => stagePoliticsPreview(params),
            });
          },
        }),
        el('button', {
          style: 'width:100%;',
          textContent: 'Refresh Climate Colors (Keep Custom)',
          onClick: () => {
            const next = cloneWorld(world);
            deriveClimateAndBiomes(next);
            if (state.preview) {
              state.preview.candidateWorld = next;
            } else {
              state.world = next;
            }
            state.lastStatus = 'Refreshed climate colors while keeping custom edits.';
            render();
            mapCtrl.markTerrainDirty();
          },
        }),
      ]),
    ]
  );

  workspace.appendChild(
    el('aside', { className: 'sidebar-right' }, [
      el('div', { className: 'sidebar-header' }, [el('span', { textContent: 'Details' })]),
      renderContextualInspector({
        world,
        entity: selectedEntity,
        mode: 'editor',
        validationIssues: validation.issues,
        onAuthorUpdate: (entityId, updates) => {
          if (state.preview) {
            state.lastStatus = 'Save or discard your preview before editing.';
            render();
            return;
          }
          state.world = applyAuthorEdit(state.world, entityId, updates, { protect: true });
          state.lastStatus = `Saved & locked "${updates.name || selectedEntity.name}".`;
          render();
        },
        onTerritoryAction: (territoryId, action) => {
          if (state.preview) return;
          if (action === 'delete_territory') {
            state.world = deleteTerritory(state.world, territoryId);
            state.selectedId = state.world.territories[0]?.id || state.world.settlements[0]?.id || null;
            state.lastStatus = 'Deleted territory (terrain and settlements kept).';
            render();
            return;
          }
          const next = cloneWorld(state.world);
          const terr = next.territories.find((t) => t.id === territoryId);
          if (!terr) return;
          if (action === 'confirm_borders') {
            for (const att of terr.borderAttachments || []) {
              if (att.status === 'needs_review') att.status = 'attached';
            }
            state.lastStatus = `Confirmed border attachments for "${terr.name}".`;
          } else if (action === 'redetect_borders') {
            terr.borderAttachments = detectBorderAttachments(next, terr.polygons);
            protectFields(terr, ['borderAttachments']);
            state.lastStatus = `Updated natural border links for "${terr.name}".`;
          }
          state.world = next;
          render();
        },
        onRouteAction: (routeId, action) => {
          if (state.preview || action !== 'reroute') return;
          const next = cloneWorld(state.world);
          const route = next.routes.find((r) => r.id === routeId);
          if (!route) return;
          const idx = buildEntityIndex(next);
          const startPt = route.fromId ? localToWorld(next, route.fromId, 0, 0, idx) : route.waypoints?.[0];
          const endPt = route.toId ? localToWorld(next, route.toId, 0, 0, idx) : route.waypoints?.[route.waypoints.length - 1];
          if (startPt && endPt) {
            const { waypoints, crossings } = computeTerrainRoute(next, startPt, endPt, { allowFerry: true });
            route.waypoints = waypoints;
            route.crossings = crossings;
            if (route.fields) {
              delete route.fields.needsReview;
              delete route.fields.reviewReason;
            }
            protectFields(route, ['waypoints']);
            state.world = next;
            state.lastStatus = `Re-routed "${route.name}" around terrain (${crossings.length} crossings).`;
            render();
          }
        },
      }),
      rightExtra,
    ])
  );

  appShell.appendChild(workspace);

  root.appendChild(appShell);
  if (directoryScrollEl) directoryScrollEl.scrollTop = prevDirScroll;

  canvasEl.classList.toggle('brush-cursor', state.toolMode !== 'select');
  mapCtrl.toolMode = state.toolMode;
  mapCtrl.brushRadiusCells = state.brushRadius;
  mapCtrl.showProtectedOverlay = state.showProtectedOverlay;
  mapCtrl.selectedId = state.selectedId;
  mapCtrl.setWorld(world, { rebuildTerrain: true });
  updateFadeClasses();
  resetSidebarFadeTimer();
}

['pointerdown', 'pointermove', 'keydown', 'wheel'].forEach((evt) => {
  window.addEventListener(evt, () => resetSidebarFadeTimer(), { passive: true });
});

render();
setTimeout(() => mapCtrl?.fitWorld(), 0);
