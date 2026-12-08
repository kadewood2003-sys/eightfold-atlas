/**
 * Shared accessible DOM helpers, world directory, validation banner,
 * Candidate preview bar, and JSON import/export modal for both Editor and Campaign.
 * Follows V2 §5 Plain-Language Interface & Progressive Disclosure.
 */

import { ENTITY_COLLECTIONS, VALIDATION_OUTCOME } from '../core/schema.js';
import { exportWorldJson, importWorldJson } from '../core/patch.js';

const FRIENDLY_GROUP_LABELS = {
  landmasses: 'Continents & Regions',
  territories: 'Kingdoms & Lands',
  routes: 'Roads & Travel Routes',
  settlements: 'Towns & Villages',
  sites: 'Places & Dungeons',
  furnishings: 'Furnishings',
  containers: 'Containers',
  actors: 'Characters & NPCs',
  statBlocks: 'Stat Blocks',
  loreNotes: 'Lore & Notes',
};

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'checked') {
      node.checked = Boolean(v);
    } else if (k === 'disabled') {
      node.disabled = Boolean(v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const arr = Array.isArray(children) ? children : [children];
  for (const child of arr) {
    if (child === null || child === undefined) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function getDisplayName(entity, { presentationMode = false } = {}) {
  if (!entity) return 'Unknown';
  if (presentationMode && entity.knowledge?.playerLabel) {
    return entity.knowledge.playerLabel;
  }
  return entity.name || 'Unnamed';
}

export function renderValidationBanner(validation, { onRepair } = {}) {
  if (!validation) return null;
  const isInvalid = validation.outcome === VALIDATION_OUTCOME.INVALID;
  const isWarn = validation.outcome === VALIDATION_OUTCOME.IMPLAUSIBLE;
  const cls = isInvalid ? 'invalid' : isWarn ? 'implausible' : 'valid';
  const icon = isInvalid ? '[BLOCKED]' : isWarn ? '[WARNING]' : '[OK]';
  const headline = isInvalid
    ? `${icon} Needs repair before saving (${validation.invalidCount} issue${validation.invalidCount === 1 ? '' : 's'})`
    : isWarn
      ? `${icon} Unusual setup (${validation.implausibleCount} note${validation.implausibleCount === 1 ? '' : 's'} — optional fix)`
      : `${icon} Everything looks ready`;

  const issueList = el(
    'div',
    {},
    validation.issues.slice(0, 5).map((issue) =>
      el('div', { style: 'margin-top:4px;font-size:12px;' }, [
        el('span', { textContent: `${issue.severity === 'invalid' ? '✖' : '▲'} ${issue.message}` }),
        issue.repairAction && onRepair
          ? el('button', {
              textContent: issue.repairAction.label,
              style: 'margin-left:8px;padding:2px 6px;font-size:11px;',
              onClick: () => onRepair(issue),
            })
          : null,
      ])
    )
  );

  return el('div', { className: `validation-banner ${cls}` }, [
    el('div', {}, [
      el('strong', { textContent: headline }),
      validation.issues.length > 0
        ? issueList
        : el('div', { className: 'muted', textContent: 'No conflicts or broken connections found.' }),
    ]),
  ]);
}

export function renderPreviewBar(preview, { onSaveKeep, onCancel, onTryAnother } = {}) {
  if (!preview) return null;
  const isBlocked = preview.validation.outcome === VALIDATION_OUTCOME.INVALID;

  return el('div', { className: 'preview-bar' }, [
    el('div', {}, [
      el('strong', { textContent: `Preview: ${preview.summary}` }),
      el('div', {
        className: 'muted',
        textContent:
          preview.conflicts.length > 0
            ? 'Your locked edits are protected and will be kept.'
            : 'Previewing changes — your saved world stays safe until you click Save & Keep.',
      }),
    ]),
    el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' }, [
      onTryAnother ? el('button', { textContent: 'Try Another', onClick: onTryAnother }) : null,
      el('button', { textContent: 'Discard', onClick: onCancel }),
      el('button', {
        className: 'primary',
        textContent: isBlocked ? 'Repair Required' : 'Save & Keep',
        disabled: isBlocked,
        onClick: onSaveKeep,
      }),
    ]),
  ]);
}

export function renderDirectory({
  world,
  selectedId,
  searchQuery,
  presentationMode = false,
  onSelect,
  onSearchChange,
}) {
  const container = el('div', { className: 'sidebar-body' });

  const searchInput = el('input', {
    type: 'search',
    placeholder: 'Search places, people, notes...',
    value: searchQuery,
    onInput: (e) => onSearchChange(e.target.value),
  });
  container.appendChild(el('div', { className: 'field-group' }, [searchInput]));

  const q = searchQuery.trim().toLowerCase();

  for (const col of ENTITY_COLLECTIONS) {
    const items = (world[col.key] || []).filter((item) => {
      if (presentationMode && item.knowledge?.gmOnly) return false;
      if (!q) return true;
      const disp = getDisplayName(item, { presentationMode }).toLowerCase();
      return disp.includes(q) || (item.tags || []).some((t) => t.toLowerCase().includes(q));
    });
    if (items.length === 0) continue;

    const group = el('div', { className: 'dir-group' }, [
      el('div', {
        className: 'dir-group-title',
        textContent: `${FRIENDLY_GROUP_LABELS[col.key] || col.label} (${items.length})`,
      }),
    ]);

    for (const item of items) {
      const markerCls = item.realization === 'stub' ? 'stub' : 'realized';
      const statusHint = [];
      if (item.persistence === 'protected') statusHint.push('Locked');
      if (item.knowledge?.gmOnly) statusHint.push('Secret');
      else if (item.knowledge?.revealed === false) statusHint.push('Hidden');

      group.appendChild(
        el(
          'button',
          {
            className: `dir-item ${item.id === selectedId ? 'active' : ''}`,
            onClick: () => onSelect(item.id),
          },
          [
            el('span', { style: 'display:flex;align-items:center;gap:6px;min-width:0;' }, [
              el('span', {
                className: `marker-dot ${markerCls}`,
                title: item.realization === 'stub' ? 'Outline only' : 'Detailed',
              }),
              el('span', {
                textContent: getDisplayName(item, { presentationMode }),
                style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
              }),
            ]),
            statusHint.length > 0
              ? el('span', { className: 'muted', style: 'font-size:11px;', textContent: statusHint.join(' · ') })
              : null,
          ]
        )
      );
    }

    container.appendChild(group);
  }

  return container;
}

export function openJsonModal({ title, initialText = '', readOnly = false, onImport = null }) {
  const backdrop = el('div', { className: 'modal-backdrop' });
  const textarea = el('textarea', { rows: 14 });
  textarea.value = initialText;
  if (readOnly) textarea.readOnly = true;

  const statusLine = el('div', { className: 'muted', style: 'margin-top:6px;' });

  const close = () => backdrop.remove();

  const card = el('div', { className: 'modal-card' }, [
    el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;' }, [
      el('strong', { textContent: title }),
      el('button', { textContent: 'Close', onClick: close }),
    ]),
    textarea,
    statusLine,
    el('div', { style: 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px;flex-wrap:wrap;' }, [
      readOnly
        ? el('button', {
            className: 'primary',
            textContent: 'Download World File',
            onClick: () => {
              const blob = new Blob([textarea.value], { type: 'application/json' });
              const a = document.createElement('a');
              a.href = URL.createObjectURL(blob);
              a.download = 'eightfold-world.json';
              a.click();
              URL.revokeObjectURL(a.href);
            },
          })
        : null,
      !readOnly && onImport
        ? el('input', {
            type: 'file',
            accept: '.json,application/json',
            style: 'width:auto;',
            onChange: async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              textarea.value = await file.text();
            },
          })
        : null,
      !readOnly && onImport
        ? el('button', {
            className: 'primary',
            textContent: 'Load World',
            onClick: () => {
              const res = importWorldJson(textarea.value);
              if (!res.ok) {
                statusLine.textContent = res.error || 'Could not load that world file.';
                statusLine.style.color = '#ffd4d4';
                return;
              }
              onImport(res.world, res.validation);
              close();
            },
          })
        : null,
    ]),
  ]);

  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
}

export function triggerExportModal(world) {
  openJsonModal({
    title: 'Save / Share World File',
    initialText: exportWorldJson(world),
    readOnly: true,
  });
}
