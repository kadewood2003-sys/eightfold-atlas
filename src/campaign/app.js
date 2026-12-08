/**
 * Eightfold-Campaign.html — GM Session Surface (V2 Plain-Language Interface)
 */

import { DAYPARTS } from '../core/schema.js';
import { createSampleWorld } from '../core/sampleWorld.js';
import { cloneWorld } from '../core/persistence.js';
import { validateWorld } from '../core/validation.js';
import { buildEntityIndex, localToWorld } from '../core/transforms.js';
import { WorldCanvasController } from '../render/worldCanvas.js';
import {
  el,
  openJsonModal,
  renderDirectory,
  renderValidationBanner,
  triggerExportModal,
} from '../ui/sharedShell.js';
import { renderContextualInspector } from '../ui/inspector.js';

const state = {
  world: createSampleWorld(),
  selectedId: 'npc_garrick',
  searchQuery: '',
  leftCollapsed: false,
  moreMenuOpen: false,
  presentationMode: false,
  fantasyStyle: true,
  lastStatus: 'Session ready.',
};

let canvasEl = null;
let mapCtrl = null;

function ensureMapController() {
  if (!canvasEl) {
    canvasEl = document.createElement('canvas');
    canvasEl.className = 'world-map-canvas';
    mapCtrl = new WorldCanvasController(canvasEl, {
      isCampaign: true,
      onSelectEntity: (id) => {
        state.selectedId = id;
        render();
      },
    });
  }
}

function cycleDaypart() {
  const next = cloneWorld(state.world);
  const idx = DAYPARTS.indexOf(next.meta.activeDaypart);
  next.meta.activeDaypart = DAYPARTS[(idx + 1) % DAYPARTS.length];
  state.world = next;
  state.lastStatus = `Time of day is now ${next.meta.activeDaypart}.`;
  render();
}

function render() {
  ensureMapController();
  const root = document.getElementById('app');
  root.innerHTML = '';
  document.body.className = state.presentationMode ? 'campaign-theme presentation-mode' : 'campaign-theme';

  const world = state.world;
  const validation = validateWorld(world);
  const index = buildEntityIndex(world);
  const selectedEntity = index.get(state.selectedId) || world.actors[0] || world.settlements[0] || null;

  const appShell = el('div', { className: 'app-root' });

  appShell.appendChild(
    el('header', { className: 'topbar' }, [
      el('div', { className: 'brand' }, [
        el('span', { textContent: 'Eightfold Campaign' }),
        el('span', {
          className: 'surface-pill',
          textContent: state.presentationMode ? 'Player Display' : 'Session View',
        }),
        el('span', { className: 'muted', textContent: `${world.meta.name} • ${world.meta.activeDaypart}` }),
      ]),
      el('div', { className: 'muted', style: 'font-size:12px;', textContent: state.lastStatus }),
    ])
  );

  const workspace = el('div', { className: 'workspace' });

  workspace.appendChild(
    el('aside', { className: `sidebar-left ${state.leftCollapsed ? 'collapsed' : ''}` }, [
      el('div', { className: 'sidebar-header' }, [
        el('span', { className: 'sidebar-title-text', textContent: 'Campaign Index' }),
        el('button', {
          textContent: state.leftCollapsed ? '»' : '«',
          onClick: () => {
            state.leftCollapsed = !state.leftCollapsed;
            render();
          },
        }),
      ]),
      renderDirectory({
        world,
        selectedId: state.selectedId,
        searchQuery: state.searchQuery,
        presentationMode: state.presentationMode,
        onSelect: (id) => {
          state.selectedId = id;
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
      }),
    ])
  );

  const mapWrap = el('div', { className: 'map-canvas-wrap' }, [canvasEl]);
  if (!state.presentationMode && validation.outcome !== 'VALID') {
    mapWrap.appendChild(el('div', { className: 'map-hud-top' }, [renderValidationBanner(validation)]));
  }
  const moreBar =
    state.moreMenuOpen && !state.presentationMode
      ? el('div', { className: 'more-menu-bar' }, [
          el('button', {
            textContent: 'Load World File...',
            onClick: () => {
              state.moreMenuOpen = false;
              openJsonModal({
                title: 'Load World File',
                onImport: (importedWorld) => {
                  state.world = importedWorld;
                  state.selectedId = importedWorld.actors[0]?.id || importedWorld.settlements[0]?.id || null;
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
        ])
      : null;

  mapWrap.appendChild(
    el('div', { className: 'floating-dock' }, [
      moreBar,
      el('div', { className: 'floating-toolbar' }, [
        el('button', {
          className: 'primary gm-only-control',
          textContent: `Time: ${world.meta.activeDaypart} → Next`,
          onClick: cycleDaypart,
        }),
        el('button', {
          textContent: state.presentationMode ? 'Exit Player Display' : 'Presentation Mode',
          onClick: () => {
            state.presentationMode = !state.presentationMode;
            state.moreMenuOpen = false;
            state.lastStatus = state.presentationMode
              ? 'Player Display active (secrets hidden).'
              : 'Returned to GM Session View.';
            render();
            setTimeout(() => mapCtrl?.fitWorld(), 0);
          },
        }),
        el('button', {
          className: 'gm-only-control',
          textContent: state.fantasyStyle ? 'Map Style: Classic' : 'Map Style: Clean',
          onClick: () => {
            state.fantasyStyle = !state.fantasyStyle;
            render();
          },
        }),
        el('button', {
          textContent: 'Fit Map',
          onClick: () => mapCtrl?.fitWorld(),
        }),
        el('button', {
          className: `gm-only-control ${state.moreMenuOpen ? 'active-tool' : ''}`,
          textContent: state.moreMenuOpen ? 'More ▴' : 'More ▾',
          onClick: () => {
            state.moreMenuOpen = !state.moreMenuOpen;
            render();
          },
        }),
      ]),
    ])
  );
  workspace.appendChild(el('main', { className: 'center-stage' }, [mapWrap]));

  workspace.appendChild(
    el('aside', { className: 'sidebar-right' }, [
      el('div', { className: 'sidebar-header' }, [el('span', { textContent: 'Details' })]),
      renderContextualInspector({
        world,
        entity: selectedEntity,
        mode: 'campaign',
        presentationMode: state.presentationMode,
        validationIssues: validation.issues,
        onCampaignTravel: (destId) => {
          const next = cloneWorld(state.world);
          next.meta.campaignState.activeSettlementId = destId;
          state.world = next;
          state.selectedId = destId;
          const idx = buildEntityIndex(next);
          const dest = idx.get(destId);
          const pt = localToWorld(next, destId, 0, 0, idx);
          state.lastStatus = `Traveled to ${dest?.name || 'destination'}.`;
          render();
          mapCtrl?.focusPoint(pt.x, pt.y, Math.max(1.1, mapCtrl.zoom));
        },
        onCampaignKnowledgeUpdate: (entityId, { revealed, gmOnly, daypart }) => {
          const next = cloneWorld(state.world);
          next.meta.activeDaypart = daypart;
          const idx = buildEntityIndex(next);
          const ent = idx.get(entityId);
          if (ent) {
            ent.knowledge.revealed = revealed;
            ent.knowledge.gmOnly = gmOnly;
          }
          state.world = next;
          state.lastStatus = `Updated session visibility (${daypart}).`;
          render();
        },
      }),
    ])
  );

  appShell.appendChild(workspace);
  root.appendChild(appShell);

  mapCtrl.selectedId = state.selectedId;
  mapCtrl.presentationMode = state.presentationMode;
  mapCtrl.fantasyStyle = state.fantasyStyle;
  mapCtrl.setWorld(world, { rebuildTerrain: true });
}

render();
setTimeout(() => mapCtrl?.fitWorld(), 0);
