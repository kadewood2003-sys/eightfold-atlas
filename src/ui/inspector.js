/**
 * Fixed right contextual inspector shared across Editor and Campaign surfaces.
 * Uses plain tabletop GM language up front; granular coordinates, IDs, and
 * field-level metadata live inside a collapsed "Advanced Details" drawer.
 */

import { DAYPARTS, REALIZATION, ROAD_CLASSES } from '../core/schema.js';
import { buildEntityIndex, localToWorld } from '../core/transforms.js';
import { el } from './sharedShell.js';

const TYPE_LABELS = {
  landmass: 'Continent / Region',
  territory: 'Kingdom / Territory',
  route: 'Road / Route',
  settlement: 'Town / Settlement',
  site: 'Place / Building / Dungeon',
  furnishing: 'Furnishing',
  container: 'Container',
  actor: 'Character / NPC',
  statBlock: 'Stat Block',
  loreNote: 'Lore / Note',
};

const REALIZATION_LABELS = {
  stub: 'Outline Only',
  realized: 'Ready for Play',
  detailed: 'Fully Detailed',
};

export function renderContextualInspector({
  world,
  entity,
  mode = 'editor', // 'editor' | 'campaign'
  presentationMode = false,
  validationIssues = [],
  onAuthorUpdate = null,
  onCampaignKnowledgeUpdate = null,
  onTerritoryAction = null,
  onRouteAction = null,
  onCampaignTravel = null,
}) {
  if (!entity) {
    return el('div', { className: 'inspector-body' }, [
      el('p', {
        className: 'muted',
        textContent: 'Click any place, region, or character on the map or directory to view or edit it.',
      }),
    ]);
  }

  const index = buildEntityIndex(world);
  const worldPos = localToWorld(world, entity.id, 0, 0, index);
  const parentName = entity.transform?.parentId
    ? index.get(entity.transform.parentId)?.name || 'Parent Region'
    : 'World Map';

  const entityIssues = validationIssues.filter((i) => i.entityId === entity.id);

  const realizationLabel = REALIZATION_LABELS[entity.realization] || 'Outline Only';
  const protectionLabel =
    entity.persistence === 'protected'
      ? 'Locked (Protected)'
      : entity.persistence === 'candidate'
        ? 'Unsaved Preview'
        : 'Generated';

  const displayName =
    presentationMode && entity.knowledge?.playerLabel
      ? entity.knowledge.playerLabel
      : entity.name;

  const root = el('div', { className: 'inspector-body' }, [
    el('div', { style: 'font-size:17px;font-weight:700;' }, [displayName]),
    el('div', { className: 'muted', style: 'font-size:12px;' }, [
      TYPE_LABELS[entity.entityType] || 'World Entry',
    ]),
    !presentationMode
      ? el('div', { className: 'badge-row' }, [
          el('span', { className: `badge ${entity.realization}`, textContent: realizationLabel }),
          el('span', { className: `badge ${entity.persistence}`, textContent: protectionLabel }),
        ])
      : null,
  ]);

  if (entityIssues.length > 0) {
    root.appendChild(
      el(
        'div',
        {
          className: `validation-banner ${entityIssues.some((i) => i.severity === 'invalid') ? 'invalid' : 'implausible'}`,
        },
        entityIssues.map((iss) =>
          el('div', { textContent: `${iss.severity === 'invalid' ? '✖' : '▲'} ${iss.message}` })
        )
      )
    );
  }

  // Plain-English Overview
  const visibilityText = entity.knowledge?.gmOnly
    ? 'GM Secret (hidden from players)'
    : entity.knowledge?.revealed === false
      ? 'Hidden until discovered'
      : entity.knowledge?.playerLabel
        ? `Players see "${entity.knowledge.playerLabel}"`
        : 'Visible to players';

  root.appendChild(
    el('div', { className: 'section-box' }, [
      el('strong', { textContent: 'Overview' }),
      el('div', { className: 'kv-list' }, [
        el('div', { className: 'kv-key', textContent: 'Located In' }),
        el('div', { textContent: parentName }),
        el('div', { className: 'kv-key', textContent: 'Players See' }),
        el('div', { textContent: visibilityText }),
      ]),
      entity.knowledge?.gmNotes && !presentationMode
        ? el('div', { className: 'muted', style: 'font-size:12px;margin-top:4px;', textContent: `GM Note: ${entity.knowledge.gmNotes}` })
        : null,
    ])
  );

  // Type-specific summaries (Territories, Routes, Settlements, Sites)
  if (entity.entityType === 'territory' && !presentationMode) {
    const atts = entity.borderAttachments || [];
    root.appendChild(
      el('div', { className: 'section-box' }, [
        el('strong', { textContent: 'Border Attachments' }),
        atts.length === 0
          ? el('div', { className: 'muted', style: 'font-size:12px;margin-top:4px;', textContent: 'Open terrain border (no river/coast/ridge locks).' })
          : el(
              'div',
              { style: 'margin-top:6px;display:flex;flex-direction:column;gap:4px;' },
              atts.map((att) =>
                el('div', { style: 'display:flex;justify-content:space-between;align-items:center;font-size:12px;' }, [
                  el('span', {
                    textContent: `${att.featureType === 'river' ? 'River' : att.featureType === 'coast' ? 'Coastline' : att.featureType === 'ridge' ? 'Mountain Ridge' : 'Open Border'}`,
                  }),
                  el('span', {
                    className: `badge ${att.status === 'needs_review' ? 'candidate' : 'realized'}`,
                    textContent: att.status === 'needs_review' ? 'Needs Review' : 'Attached',
                  }),
                ])
              )
            ),
        mode === 'editor' && onTerritoryAction
          ? el('div', { style: 'display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;' }, [
              atts.some((a) => a.status === 'needs_review')
                ? el('button', {
                    textContent: 'Confirm Borders',
                    onClick: () => onTerritoryAction(entity.id, 'confirm_borders'),
                  })
                : null,
              el('button', {
                textContent: 'Detect Coast / River Links',
                onClick: () => onTerritoryAction(entity.id, 'redetect_borders'),
              }),
              el('button', {
                style: 'border-color:#e25d5d;color:#ffd4d4;',
                textContent: 'Delete Territory',
                onClick: () => onTerritoryAction(entity.id, 'delete_territory'),
              }),
            ])
          : null,
      ])
    );
  }

  if (entity.entityType === 'route') {
    const fromName = entity.fromId ? index.get(entity.fromId)?.name || 'Origin' : 'Map Point';
    const toName = entity.toId ? index.get(entity.toId)?.name || 'Destination' : 'Map Point';
    const crossings = entity.crossings || [];
    root.appendChild(
      el('div', { className: 'section-box' }, [
        el('strong', { textContent: 'Road & Crossings' }),
        el('div', { className: 'kv-list', style: 'margin-top:4px;' }, [
          el('div', { className: 'kv-key', textContent: 'Connects' }),
          el('div', { textContent: `${fromName} ↔ ${toName}` }),
          el('div', { className: 'kv-key', textContent: 'Road Class' }),
          el('div', { textContent: entity.roadClass || 'Regional highway' }),
          el('div', { className: 'kv-key', textContent: 'Crossings' }),
          el('div', {
            textContent:
              crossings.length === 0
                ? 'None'
                : crossings.map((c) => (c.type === 'bridge' ? 'Bridge' : c.type === 'ferry' ? 'Ferry' : 'Mountain Pass')).join(', '),
          }),
        ]),
        mode === 'editor' && onRouteAction
          ? el('div', { style: 'margin-top:8px;' }, [
              el('button', {
                textContent: 'Re-route Around Terrain',
                onClick: () => onRouteAction(entity.id, 'reroute'),
              }),
            ])
          : null,
      ])
    );
  }

  // Connected travel convenience in Campaign mode (V2 §7)
  if (mode === 'campaign' && onCampaignTravel && !presentationMode && (entity.entityType === 'settlement' || entity.entityType === 'route')) {
    const connected = [];
    if (entity.entityType === 'settlement') {
      for (const r of world.routes || []) {
        if (r.fromId === entity.id && r.toId) {
          const dest = index.get(r.toId);
          if (dest) connected.push({ route: r, dest });
        } else if (r.toId === entity.id && r.fromId) {
          const dest = index.get(r.fromId);
          if (dest) connected.push({ route: r, dest });
        }
      }
    } else if (entity.entityType === 'route') {
      if (entity.fromId && index.get(entity.fromId)) connected.push({ route: entity, dest: index.get(entity.fromId) });
      if (entity.toId && index.get(entity.toId)) connected.push({ route: entity, dest: index.get(entity.toId) });
    }
    if (connected.length > 0) {
      root.appendChild(
        el('div', { className: 'section-box' }, [
          el('strong', { textContent: 'Quick Travel' }),
          el('div', { className: 'muted', style: 'font-size:11px;margin:2px 0 6px;', textContent: 'Jump directly to a connected town without advancing time.' }),
          el(
            'div',
            { style: 'display:flex;flex-direction:column;gap:6px;' },
            connected.map(({ route, dest }) =>
              el('button', {
                textContent: `Follow ${route.name} → ${dest.name}`,
                onClick: () => onCampaignTravel(dest.id),
              })
            )
          ),
        ])
      );
    }
  }

  // Mode-specific primary controls (simple, core actions only)
  if (mode === 'editor' && onAuthorUpdate) {
    const nameInput = el('input', { type: 'text', value: entity.name });
    const playerLabelInput = el('input', {
      type: 'text',
      placeholder: 'Optional name shown to players',
      value: entity.knowledge?.playerLabel || '',
    });
    const realizationSel = el(
      'select',
      {},
      Object.values(REALIZATION).map((r) => {
        const opt = el('option', { value: r, textContent: REALIZATION_LABELS[r] || r });
        if (entity.realization === r) opt.selected = true;
        return opt;
      })
    );
    const xInput = el('input', { type: 'text', value: String(entity.transform?.x ?? 0) });
    const yInput = el('input', { type: 'text', value: String(entity.transform?.y ?? 0) });

    // Contextual fields per type
    let extraFieldNode = null;
    let getExtraUpdates = () => ({});

    if (entity.entityType === 'territory') {
      const kindSel = el(
        'select',
        {},
        [
          ['country', 'Kingdom / Country'],
          ['disputed', 'Disputed Borderlands'],
          ['neutral', 'Neutral March'],
          ['water', 'Sea Claim'],
        ].map(([v, l]) => {
          const o = el('option', { value: v, textContent: l });
          if (entity.kind === v) o.selected = true;
          return o;
        })
      );
      const colorIn = el('input', { type: 'color', value: entity.colorHint || '#3b6e52', style: 'height:32px;padding:2px;' });
      extraFieldNode = el('div', { style: 'display:grid;grid-template-columns:2fr 1fr;gap:8px;' }, [
        el('div', { className: 'field-group' }, [el('label', { textContent: 'Realm Type' }), kindSel]),
        el('div', { className: 'field-group' }, [el('label', { textContent: 'Tint' }), colorIn]),
      ]);
      getExtraUpdates = () => ({
        kind: kindSel.value,
        colorHint: colorIn.value,
        patternHint: kindSel.value === 'disputed' ? 'hatched' : kindSel.value === 'neutral' ? 'dashed' : 'solid',
      });
    } else if (entity.entityType === 'settlement') {
      const purpSel = el(
        'select',
        {},
        [
          ['port', 'Port'],
          ['town', 'Market Town'],
          ['village', 'Village'],
          ['fortress', 'Fortress / Keep'],
          ['city', 'City'],
        ].map(([v, l]) => {
          const o = el('option', { value: v, textContent: l });
          if (entity.purpose === v) o.selected = true;
          return o;
        })
      );
      const popIn = el('input', { type: 'number', value: String(entity.approxPopulation || 0) });
      extraFieldNode = el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:8px;' }, [
        el('div', { className: 'field-group' }, [el('label', { textContent: 'Settlement Role' }), purpSel]),
        el('div', { className: 'field-group' }, [el('label', { textContent: 'Approx. People' }), popIn]),
      ]);
      getExtraUpdates = () => ({
        purpose: purpSel.value,
        approxPopulation: Math.max(0, Number(popIn.value) || 0),
      });
    } else if (entity.entityType === 'route') {
      const clsSel = el(
        'select',
        {},
        ROAD_CLASSES.map((rc) => {
          const o = el('option', { value: rc, textContent: rc });
          if (entity.roadClass === rc) o.selected = true;
          return o;
        })
      );
      extraFieldNode = el('div', { className: 'field-group' }, [el('label', { textContent: 'Road Class' }), clsSel]);
      getExtraUpdates = () => ({ roadClass: clsSel.value });
    } else if (entity.entityType === 'site') {
      const archSel = el(
        'select',
        {},
        [
          ['building', 'Building'],
          ['castle', 'Castle'],
          ['ruin', 'Ruins'],
          ['cave', 'Cave'],
          ['dungeon', 'Dungeon'],
          ['landmark', 'Landmark'],
        ].map(([v, l]) => {
          const o = el('option', { value: v, textContent: l });
          if (entity.siteArchetype === v) o.selected = true;
          return o;
        })
      );
      extraFieldNode = el('div', { className: 'field-group' }, [el('label', { textContent: 'Place Type' }), archSel]);
      getExtraUpdates = () => ({ siteArchetype: archSel.value });
    }

    const saveEdits = () => {
      onAuthorUpdate(entity.id, {
        name: nameInput.value.trim() || entity.name,
        realization: realizationSel.value,
        'knowledge.playerLabel': playerLabelInput.value.trim() || null,
        'transform.x': Number(xInput.value) || 0,
        'transform.y': Number(yInput.value) || 0,
        ...getExtraUpdates(),
      });
    };

    root.appendChild(
      el('div', { className: 'section-box' }, [
        el('strong', { textContent: 'Edit Details' }),
        el('div', { className: 'muted', style: 'font-size:11px;margin:2px 0 8px;', textContent: 'Edited facts are locked against map regeneration.' }),
        el('div', { className: 'field-group' }, [el('label', { textContent: 'Name' }), nameInput]),
        extraFieldNode,
        el('div', { className: 'field-group' }, [el('label', { textContent: 'Alias for Players' }), playerLabelInput]),
        el('button', {
          className: 'primary',
          textContent: 'Save & Lock Edits',
          onClick: saveEdits,
        }),
      ])
    );

    // Collapsed Advanced Details drawer for coordinates, realization stage, & technical metadata
    root.appendChild(
      el('details', { className: 'section-box advanced-details' }, [
        el('summary', { style: 'cursor:pointer;font-weight:600;font-size:12px;', textContent: 'Advanced Details' }),
        el('div', { style: 'margin-top:8px;' }, [
          el('div', { className: 'field-group' }, [el('label', { textContent: 'Detail Stage' }), realizationSel]),
          el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:8px;' }, [
            el('div', { className: 'field-group' }, [el('label', { textContent: 'Offset X' }), xInput]),
            el('div', { className: 'field-group' }, [el('label', { textContent: 'Offset Y' }), yInput]),
          ]),
          el('div', { className: 'kv-list' }, [
            el('div', { className: 'kv-key', textContent: 'Map Position' }),
            el('div', { className: 'mono', textContent: `${worldPos.x.toFixed(0)}, ${worldPos.y.toFixed(0)}` }),
            el('div', { className: 'kv-key', textContent: 'Footprint Size' }),
            el('div', {
              className: 'mono',
              textContent: `${entity.transform?.bounds?.width ?? 0} × ${entity.transform?.bounds?.height ?? 0}`,
            }),
            el('div', { className: 'kv-key', textContent: 'Locked Fields' }),
            el('div', {
              className: 'mono',
              textContent: entity.protectedFields?.length > 0 ? entity.protectedFields.join(', ') : 'None',
            }),
            el('div', { className: 'kv-key', textContent: 'Internal ID' }),
            el('div', { className: 'mono', textContent: entity.id }),
          ]),
        ]),
      ])
    );
  }

  if (mode === 'campaign' && onCampaignKnowledgeUpdate && !presentationMode) {
    const revealedChk = el('input', { type: 'checkbox', checked: Boolean(entity.knowledge?.revealed), style: 'width:auto;' });
    const gmOnlyChk = el('input', { type: 'checkbox', checked: Boolean(entity.knowledge?.gmOnly), style: 'width:auto;' });
    const daypartSel = el(
      'select',
      {},
      DAYPARTS.map((d) => {
        const opt = el('option', { value: d, textContent: d });
        if (world.meta.activeDaypart === d) opt.selected = true;
        return opt;
      })
    );

    root.appendChild(
      el('div', { className: 'section-box' }, [
        el('strong', { textContent: 'Table Controls' }),
        el('label', { style: 'display:flex;align-items:center;gap:8px;margin:8px 0;' }, [
          revealedChk,
          el('span', { textContent: 'Discovered by Players' }),
        ]),
        el('label', { style: 'display:flex;align-items:center;gap:8px;margin:8px 0;' }, [
          gmOnlyChk,
          el('span', { textContent: 'GM Secret (hide on Player Display)' }),
        ]),
        el('div', { className: 'field-group' }, [el('label', { textContent: 'Time of Day' }), daypartSel]),
        el('button', {
          className: 'primary',
          textContent: 'Apply Changes',
          onClick: () => {
            onCampaignKnowledgeUpdate(entity.id, {
              revealed: revealedChk.checked,
              gmOnly: gmOnlyChk.checked,
              daypart: daypartSel.value,
            });
          },
        }),
      ])
    );

    root.appendChild(
      el('details', { className: 'section-box advanced-details' }, [
        el('summary', { style: 'cursor:pointer;font-weight:600;font-size:12px;', textContent: 'Advanced Details' }),
        el('div', { className: 'kv-list', style: 'margin-top:8px;' }, [
          el('div', { className: 'kv-key', textContent: 'Map Position' }),
          el('div', { className: 'mono', textContent: `${worldPos.x.toFixed(0)}, ${worldPos.y.toFixed(0)}` }),
          el('div', { className: 'kv-key', textContent: 'Locked Fields' }),
          el('div', {
            className: 'mono',
            textContent: entity.protectedFields?.length > 0 ? entity.protectedFields.join(', ') : 'None',
          }),
          el('div', { className: 'kv-key', textContent: 'Internal ID' }),
          el('div', { className: 'mono', textContent: entity.id }),
        ]),
      ])
    );
  }

  return root;
}
