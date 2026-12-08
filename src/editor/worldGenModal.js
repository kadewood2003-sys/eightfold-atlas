/**
 * Single clear pop-up World Creation Menu with Live Real-Time Map Preview (V2 §5, §6).
 * Upfront controls cover Land Layout, Landmasses (1-12), Climate (Mixed/Latitude/presets),
 * Land vs. Ocean %, and opt-in Kingdoms toggle. Granular sliders stay collapsed under Advanced Options.
 */

import { DISALLOWABLE_BIOMES, BIOMES, getEffectiveBiome } from '../gen/climateBiome.js';
import { generateWorldGeography, normalizeLayoutStyle } from '../gen/worldGen.js';
import { applyWorldGenPoliticsOption } from '../gen/politicsGen.js';
import { createWorld } from '../core/schema.js';
import { localToWorld, buildEntityIndex } from '../core/transforms.js';
import { BIOME_RGB, DEEP_OCEAN_BG, WATER_COLORS, shadeTerrainColor } from '../render/palette.js';
import { el } from '../ui/sharedShell.js';

function drawLiveModalPreview(canvas, previewWorld) {
  const geo = previewWorld.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const w = geo.width || 1600;
  const h = geo.height || 1000;

  // Render terrain pixels at native grid resolution, then draw crisply without blur
  const off = document.createElement('canvas');
  off.width = cols;
  off.height = rows;
  const offCtx = off.getContext('2d');
  const img = offCtx.createImageData(cols, rows);
  const data = img.data;
  const mtnTrans = previewWorld.meta?.worldGenParams?.mountainTransition ?? 0.55;

  for (let y = 0; y < rows; y += 1) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(rows - 1, y + 1);
    for (let x = 0; x < cols; x += 1) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(cols - 1, x + 1);
      const idx = y * cols + x;
      const elev = geo.elevationGrid[idx] ?? 0;
      const isWater = (geo.waterMask[idx] ?? 1) > 0;
      const biomeId = getEffectiveBiome(geo, idx);
      const rgb = BIOME_RGB[biomeId] || BIOME_RGB.plains;
      const nwVal = geo.elevationGrid[ym * cols + xm] ?? elev;
      const seVal = geo.elevationGrid[yp * cols + xp] ?? elev;
      const shaded = shadeTerrainColor(rgb, elev, isWater, (seVal - nwVal) * 0.75, mtnTrans);
      const p = idx * 4;
      data[p] = shaded[0];
      data[p + 1] = shaded[1];
      data[p + 2] = shaded[2];
      data[p + 3] = 255;
    }
  }
  offCtx.putImageData(img, 0, 0);

  const cw = canvas.width;
  const ch = canvas.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = DEEP_OCEAN_BG;
  ctx.fillRect(0, 0, cw, ch);

  const scaleX = cw / w;
  const scaleY = ch / h;
  ctx.save();
  ctx.scale(scaleX, scaleY);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, 0, 0, w, h);

  // Coastlines
  if (geo.coastlines?.length) {
    ctx.strokeStyle = WATER_COLORS.coastInk;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (const seg of geo.coastlines) {
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
    }
    ctx.stroke();
  }

  // Rivers
  if (geo.rivers?.length) {
    ctx.strokeStyle = WATER_COLORS.riverStroke;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const riv of geo.rivers) {
      if (!riv.points || riv.points.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(riv.points[0].x, riv.points[0].y);
      for (let i = 1; i < riv.points.length; i += 1) {
        ctx.lineTo(riv.points[i].x, riv.points[i].y);
      }
      ctx.stroke();
    }
  }

  // Optional political territories & settlement dots
  for (const terr of previewWorld.territories || []) {
    const color = terr.colorHint || '#3672d9';
    ctx.save();
    ctx.beginPath();
    for (const ring of terr.polygons || []) {
      if (!ring.length) continue;
      ctx.moveTo(ring[0].x, ring[0].y);
      for (let i = 1; i < ring.length; i += 1) ctx.lineTo(ring[i].x, ring[i].y);
      ctx.closePath();
    }
    ctx.fillStyle = `${color}30`;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 4.2;
    ctx.stroke();
    ctx.restore();
  }

  const index = buildEntityIndex(previewWorld);
  for (const s of previewWorld.settlements || []) {
    const pt = localToWorld(previewWorld, s.id, 0, 0, index);
    ctx.fillStyle = s.tags?.includes('CAPITAL') ? '#ffd86b' : '#ffffff';
    ctx.strokeStyle = '#0d1015';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, s.tags?.includes('CAPITAL') ? 10 : 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

export function openWorldGenModal({ currentWorld, onPreviewWorld }) {
  const params = { ...currentWorld.meta.worldGenParams };
  const initialLayout = normalizeLayoutStyle(params.silhouetteStyle);
  let seedVal = currentWorld.meta.seed || 'eightfold-seed-1';
  let preserveProtected = true;

  const backdrop = el('div', { className: 'modal-backdrop' });
  const close = () => backdrop.remove();

  const seedInput = el('input', { type: 'text', value: seedVal });

  const styleSelect = el(
    'select',
    {},
    [
      ['single', 'Single Landmass'],
      ['separate', 'Separate Landmasses'],
      ['mixed', 'Mixed Landmasses'],
    ].map(([val, lbl]) => {
      const o = el('option', { value: val, textContent: lbl });
      if (initialLayout === val) o.selected = true;
      return o;
    })
  );

  const contSelect = el(
    'select',
    {},
    Array.from({ length: 12 }, (_, idx) => {
      const n = idx + 1;
      const o = el('option', { value: String(n), textContent: `${n} Landmass${n > 1 ? 'es' : ''}` });
      const initCount = initialLayout === 'single' ? 1 : Math.max(2, Math.min(12, Number(params.continentCount) || 2));
      if (initCount === n) o.selected = true;
      return o;
    })
  );
  const contFieldLabel = el('label', { textContent: 'Landmasses (1–12)' });
  const contFieldGroup = el('div', { className: 'field-group' }, [contFieldLabel, contSelect]);

  const climateSelect = el(
    'select',
    {},
    [
      ['mixed', 'Mixed'],
      ['latitude', 'Latitude (Polar → Equator)'],
      ['temperate', 'Temperate'],
      ['tropical', 'Tropical'],
      ['arid', 'Warm & Dry'],
      ['boreal', 'Cold & Northern'],
    ].map(([val, lbl]) => {
      const o = el('option', { value: val, textContent: lbl });
      if ((params.climateBand || 'mixed') === val) o.selected = true;
      return o;
    })
  );

  let previewTimer = null;
  const scheduleLivePreview = (immediate = false) => {
    if (previewTimer) clearTimeout(previewTimer);
    if (immediate) {
      updateLivePreview();
    } else {
      previewTimer = setTimeout(updateLivePreview, 45);
    }
  };

  function makePercentRange(label, initial, min, max, step) {
    const valSpan = el('span', { className: 'muted', style: 'font-size:12px;', textContent: `${Math.round(Number(initial) * 100)}%` });
    const input = el('input', {
      type: 'range',
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(initial),
      onInput: () => {
        valSpan.textContent = `${Math.round(Number(input.value) * 100)}%`;
        scheduleLivePreview(false);
      },
    });
    const row = el('div', { className: 'field-group' }, [
      el('div', { style: 'display:flex;justify-content:space-between;align-items:center;' }, [
        el('label', { textContent: label }),
        valSpan,
      ]),
      input,
    ]);
    return { row, input };
  }

  const landRatio = makePercentRange('Land vs. Ocean', params.landToOceanRatio ?? 0.36, 0.18, 0.58, 0.02);
  const coastIndent = makePercentRange('Coastline Detail', params.coastlineIndentation ?? 0.6, 0.15, 0.95, 0.05);
  const bayDepth = makePercentRange('Bays & Inlets', params.bayDepth ?? 0.55, 0.15, 0.95, 0.05);
  const mtnProm = makePercentRange('Mountain Size', params.mountainProminence ?? 0.6, 0.15, 0.95, 0.05);
  const mtnTrans = makePercentRange('Foothill Slope', params.mountainTransition ?? 0.55, 0.15, 0.95, 0.05);
  const tempRange = makePercentRange('Warmth', params.temperature ?? 0.5, 0.1, 0.9, 0.05);
  const moistRange = makePercentRange('Rainfall', params.moisture ?? 0.55, 0.1, 0.9, 0.05);
  const riverRange = makePercentRange('Rivers', params.riverAbundance ?? 0.6, 0, 0.95, 0.05);
  const lakeRange = makePercentRange('Inland Lakes', params.inlandLakes ?? 0.45, 0, 0.9, 0.05);

  const disallowedSet = new Set(params.disallowedBiomes || []);
  const disallowedBoxes = DISALLOWABLE_BIOMES.map((bId) => {
    const chk = el('input', {
      type: 'checkbox',
      checked: disallowedSet.has(bId),
      style: 'width:auto;',
      onChange: () => scheduleLivePreview(true),
    });
    return {
      bId,
      chk,
      el: el('label', { style: 'display:inline-flex;align-items:center;gap:6px;margin-right:10px;font-size:12px;' }, [
        chk,
        el('span', { textContent: BIOMES[bId]?.label || bId }),
      ]),
    };
  });

  const genKingdomsChk = el('input', {
    type: 'checkbox',
    checked: Boolean(params.generateKingdoms),
    style: 'width:auto;',
    onChange: () => scheduleLivePreview(true),
  });
  const kingdomCountSel = el(
    'select',
    { onChange: () => scheduleLivePreview(true) },
    Array.from({ length: 11 }, (_, idx) => {
      const n = idx + 2;
      const o = el('option', { value: String(n), textContent: `${n} Kingdoms` });
      if ((params.kingdomCount ?? 3) === n) o.selected = true;
      return o;
    })
  );
  const disputedChk = el('input', {
    type: 'checkbox',
    checked: params.includeDisputed !== false,
    style: 'width:auto;',
    onChange: () => scheduleLivePreview(true),
  });

  const preserveChk = el('input', {
    type: 'checkbox',
    checked: true,
    style: 'width:auto;',
    onChange: () => {
      preserveProtected = preserveChk.checked;
    },
  });

  const syncLayoutCountUI = () => {
    const isSingle = styleSelect.value === 'single';
    if (isSingle) {
      contSelect.value = '1';
      contSelect.disabled = true;
      contFieldGroup.style.opacity = '0.55';
      contFieldLabel.textContent = 'Landmasses (Single)';
    } else {
      contSelect.disabled = false;
      contFieldGroup.style.opacity = '1';
      contFieldLabel.textContent = 'Landmasses (2–12)';
      if (Number(contSelect.value) < 2) {
        contSelect.value = styleSelect.value === 'separate' ? '4' : '3';
      }
    }
  };

  styleSelect.addEventListener('change', () => {
    syncLayoutCountUI();
    scheduleLivePreview(true);
  });
  contSelect.addEventListener('change', () => scheduleLivePreview(true));
  climateSelect.addEventListener('change', () => scheduleLivePreview(true));
  seedInput.addEventListener('change', () => scheduleLivePreview(true));

  const collectParams = () => {
    const layout = styleSelect.value;
    const countVal = layout === 'single' ? 1 : Math.max(1, Math.min(12, Number(contSelect.value) || 2));
    return {
      seed: seedInput.value.trim() || 'eightfold-seed-1',
      continentCount: countVal,
      silhouetteStyle: layout,
      climateBand: climateSelect.value,
      landToOceanRatio: Number(landRatio.input.value),
      coastlineIndentation: Number(coastIndent.input.value),
      bayDepth: Number(bayDepth.input.value),
      mountainProminence: Number(mtnProm.input.value),
      mountainTransition: Number(mtnTrans.input.value),
      temperature: Number(tempRange.input.value),
      moisture: Number(moistRange.input.value),
      riverAbundance: Number(riverRange.input.value),
      inlandLakes: Number(lakeRange.input.value),
      disallowedBiomes: disallowedBoxes.filter((b) => b.chk.checked).map((b) => b.bId),
      generateKingdoms: genKingdomsChk.checked,
      kingdomCount: Number(kingdomCountSel.value),
      includeDisputed: disputedChk.checked,
    };
  };

  // Live preview canvas & status
  const previewCanvas = el('canvas', { className: 'worldgen-preview-canvas', width: 480, height: 300 });
  const previewCaption = el('div', { className: 'muted', style: 'font-size:11px;', textContent: 'Generating live preview...' });

  function updateLivePreview() {
    const nextParams = collectParams();
    // Fast 200x125 preview world (cellSize = 8) using the exact same generation rules
    const previewBase = createWorld({
      seed: nextParams.seed,
      width: 1600,
      height: 1000,
    });
    previewBase.worldGeo.cellSize = 8;
    previewBase.worldGeo.gridCols = 200;
    previewBase.worldGeo.gridRows = 125;

    let previewWorld = generateWorldGeography(previewBase, nextParams, { preserveProtected: false });
    if (nextParams.generateKingdoms) {
      previewWorld = applyWorldGenPoliticsOption(previewBase, previewWorld, nextParams);
    }

    drawLiveModalPreview(previewCanvas, previewWorld);

    const lmCount = previewWorld.landmasses?.length || 0;
    const terrCount = previewWorld.territories?.length || 0;
    const setCount = previewWorld.settlements?.length || 0;
    const climateLbl =
      nextParams.climateBand === 'latitude'
        ? 'Latitude'
        : nextParams.climateBand === 'mixed'
          ? 'Mixed'
          : nextParams.climateBand;
    previewCaption.textContent = nextParams.generateKingdoms
      ? `${lmCount} landmass${lmCount === 1 ? '' : 'es'} • ${terrCount} kingdom${terrCount === 1 ? '' : 's'} • ${setCount} towns • ${climateLbl}`
      : `${lmCount} landmass${lmCount === 1 ? '' : 'es'} • Pure Geography • ${climateLbl} • ${Math.round(nextParams.landToOceanRatio * 100)}% Land`;
  }

  const rerollSeed = () => {
    seedInput.value = `seed-${Math.floor(Math.random() * 900000 + 100000)}`;
    scheduleLivePreview(true);
  };

  const advancedDetails = el('details', { style: 'margin:10px 0;padding:8px;border:1px solid var(--border);border-radius:6px;' }, [
    el('summary', { style: 'cursor:pointer;font-weight:600;', textContent: 'Advanced Options' }),
    el('div', { className: 'field-group', style: 'margin-top:10px;' }, [
      el('label', { textContent: 'World Seed (optional)' }),
      el('div', { style: 'display:flex;gap:6px;' }, [
        seedInput,
        el('button', {
          textContent: 'Randomize',
          onClick: rerollSeed,
        }),
      ]),
    ]),
    el('div', { style: 'margin-top:8px;display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;' }, [
      coastIndent.row,
      bayDepth.row,
      mtnProm.row,
      mtnTrans.row,
      tempRange.row,
      moistRange.row,
      riverRange.row,
      lakeRange.row,
    ]),
    el('div', { style: 'margin-top:8px;display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;align-items:center;' }, [
      el('div', { className: 'field-group' }, [el('label', { textContent: 'Kingdom Count (Mixed/Single)' }), kingdomCountSel]),
      el('label', { style: 'display:flex;align-items:center;gap:8px;font-size:12px;margin-top:14px;' }, [
        disputedChk,
        el('span', { textContent: 'Include disputed borderland' }),
      ]),
    ]),
    el('div', { style: 'margin-top:8px;' }, [
      el('div', { className: 'muted', style: 'font-size:12px;margin-bottom:4px;', textContent: 'Exclude Terrains:' }),
      el('div', {}, disallowedBoxes.map((b) => b.el)),
    ]),
    el('label', { style: 'display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12px;' }, [
      preserveChk,
      el('span', { textContent: 'Keep my hand-painted land & terrain edits' }),
    ]),
  ]);

  const controlsCol = el('div', {}, [
    el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px;' }, [
      el('div', { className: 'field-group' }, [el('label', { textContent: 'Landmass Layout' }), styleSelect]),
      contFieldGroup,
      el('div', { className: 'field-group' }, [el('label', { textContent: 'Climate' }), climateSelect]),
      landRatio.row,
    ]),
    el('label', { style: 'display:flex;align-items:center;gap:8px;margin:8px 0 4px;padding:8px 10px;border:1px solid var(--border);border-radius:6px;background:rgba(255,255,255,0.03);cursor:pointer;' }, [
      genKingdomsChk,
      el('span', { style: 'font-weight:600;', textContent: 'Generate Kingdoms & Territories' }),
      el('span', { className: 'muted', style: 'font-size:11px;margin-left:auto;', textContent: 'Off = Geography only' }),
    ]),
    el('div', { style: 'display:flex;align-items:center;gap:8px;margin:8px 0 2px;' }, [
      el('button', {
        style: 'flex:1;font-weight:600;',
        textContent: 'Reroll World / New Seed',
        onClick: rerollSeed,
      }),
    ]),
    advancedDetails,
  ]);

  const previewCol = el('div', { className: 'worldgen-preview-box' }, [
    el('div', { style: 'display:flex;justify-content:space-between;align-items:center;' }, [
      el('strong', { style: 'font-size:12px;', textContent: 'Live Map Preview' }),
      el('button', {
        textContent: 'New Seed',
        style: 'padding:3px 8px;font-size:11px;',
        onClick: rerollSeed,
      }),
    ]),
    previewCanvas,
    previewCaption,
  ]);

  const card = el('div', { className: 'modal-card modal-wide' }, [
    el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;' }, [
      el('strong', { textContent: 'Create New World' }),
      el('button', { textContent: 'Close', onClick: close }),
    ]),
    el('div', { className: 'worldgen-layout' }, [controlsCol, previewCol]),
    el('div', { style: 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px;' }, [
      el('button', { textContent: 'Cancel', onClick: close }),
      el('button', {
        className: 'primary',
        textContent: 'Preview World',
        onClick: () => {
          const nextParams = collectParams();
          close();
          onPreviewWorld(nextParams, { preserveProtected });
        },
      }),
    ]),
  ]);

  syncLayoutCountUI();
  updateLivePreview();

  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
}
