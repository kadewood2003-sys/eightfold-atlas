/**
 * Single clear pop-up Region & Politics Generation Menu (V2 §5, §6, §7).
 * Plain tabletop language up front; granular options stay collapsed.
 */

import { el } from '../ui/sharedShell.js';

export function openPoliticsGenModal({ currentWorld, onPreviewPolitics }) {
  const backdrop = el('div', { className: 'modal-backdrop' });
  const close = () => backdrop.remove();

  const kingdomSel = el(
    'select',
    {},
    [1, 2, 3, 4, 5, 6].map((n) => {
      const o = el('option', { value: String(n), textContent: `${n} Kingdom${n > 1 ? 's' : ''}` });
      if (n === 3) o.selected = true;
      return o;
    })
  );

  const settlementSel = el(
    'select',
    {},
    [
      [4, 'Sparse (4 Towns)'],
      [8, 'Standard (8 Towns)'],
      [12, 'Settled (12 Towns)'],
      [18, 'Bustling (18 Towns)'],
    ].map(([val, lbl]) => {
      const o = el('option', { value: String(val), textContent: lbl });
      if (val === 8) o.selected = true;
      return o;
    })
  );

  const siteSel = el(
    'select',
    {},
    [
      [0, 'None'],
      [3, 'A Few (3 Sites)'],
      [6, 'Many (6 Sites)'],
    ].map(([val, lbl]) => {
      const o = el('option', { value: String(val), textContent: lbl });
      if (val === 3) o.selected = true;
      return o;
    })
  );

  const disputedChk = el('input', { type: 'checkbox', checked: true, style: 'width:auto;' });
  const regenTerrChk = el('input', { type: 'checkbox', checked: true, style: 'width:auto;' });
  const regenSetChk = el('input', { type: 'checkbox', checked: true, style: 'width:auto;' });
  const regenRoutesChk = el('input', { type: 'checkbox', checked: true, style: 'width:auto;' });
  const seedInput = el('input', {
    type: 'text',
    value: `${currentWorld.meta.seed || 'eightfold'}-regions`,
  });

  const advancedDetails = el(
    'details',
    { style: 'margin:10px 0;padding:8px;border:1px solid var(--border);border-radius:6px;' },
    [
      el('summary', { style: 'cursor:pointer;font-weight:600;', textContent: 'Advanced Options' }),
      el('div', { className: 'field-group', style: 'margin-top:8px;' }, [
        el('label', { textContent: 'Region Seed (optional)' }),
        el('div', { style: 'display:flex;gap:6px;' }, [
          seedInput,
          el('button', {
            textContent: 'Randomize',
            onClick: () => {
              seedInput.value = `reg-${Math.floor(Math.random() * 900000 + 100000)}`;
            },
          }),
        ]),
      ]),
      el('label', { style: 'display:flex;align-items:center;gap:8px;margin-top:6px;font-size:12px;' }, [
        disputedChk,
        el('span', { textContent: 'Include disputed borderland zone' }),
      ]),
      el('label', { style: 'display:flex;align-items:center;gap:8px;margin-top:6px;font-size:12px;' }, [
        regenTerrChk,
        el('span', { textContent: 'Generate kingdoms & borders (keeps locked ones)' }),
      ]),
      el('label', { style: 'display:flex;align-items:center;gap:8px;margin-top:6px;font-size:12px;' }, [
        regenSetChk,
        el('span', { textContent: 'Generate towns & wilderness sites (keeps locked ones)' }),
      ]),
      el('label', { style: 'display:flex;align-items:center;gap:8px;margin-top:6px;font-size:12px;' }, [
        regenRoutesChk,
        el('span', { textContent: 'Connect towns with regional roads & crossings' }),
      ]),
    ]
  );

  const card = el('div', { className: 'modal-card' }, [
    el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;' }, [
      el('strong', { textContent: 'Populate Kingdoms, Roads & Towns' }),
      el('button', { textContent: 'Close', onClick: close }),
    ]),
    el('p', {
      className: 'muted',
      style: 'font-size:12px;margin:0 0 10px;',
      textContent: 'Places kingdoms along rivers and mountain ridges, towns at harbors and crossings, and roads through valleys. Locked edits are preserved.',
    }),
    el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px;' }, [
      el('div', { className: 'field-group' }, [el('label', { textContent: 'Kingdoms' }), kingdomSel]),
      el('div', { className: 'field-group' }, [el('label', { textContent: 'Towns & Villages' }), settlementSel]),
      el('div', { className: 'field-group' }, [el('label', { textContent: 'Wilderness Sites' }), siteSel]),
    ]),
    advancedDetails,
    el('div', { style: 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px;' }, [
      el('button', { textContent: 'Cancel', onClick: close }),
      el('button', {
        className: 'primary',
        textContent: 'Preview Regions',
        onClick: () => {
          onPreviewPolitics({
            kingdomCount: Number(kingdomSel.value),
            settlementCount: Number(settlementSel.value),
            wildernessSiteCount: Number(siteSel.value),
            includeDisputed: disputedChk.checked,
            regenerateTerritories: regenTerrChk.checked,
            regenerateSettlements: regenSetChk.checked,
            regenerateRoutes: regenRoutesChk.checked,
            seed: seedInput.value.trim() || `${currentWorld.meta.seed}-regions`,
          });
          close();
        },
      }),
    ]),
  ]);

  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
}
