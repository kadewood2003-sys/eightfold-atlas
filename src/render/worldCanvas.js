/**
 * Shared Cartographic World Canvas Renderer (used by both Editor and Campaign).
 * Supports multi-scale zoom/pan, authoritative terrain ImageData rendering,
 * coastlines, rivers, lakes, forest canopy detail at zoom, and entity markers.
 */

import { BIOME_RGB, DEEP_OCEAN_BG, WATER_COLORS, shadeTerrainColor } from './palette.js';
import { getEffectiveBiome } from '../gen/climateBiome.js';
import { localToWorld, buildEntityIndex } from '../core/transforms.js';
import { getSubdivisionFactor, renderSubdividedTerrainTile } from './subdivision.js';
import { pointInPolygons } from '../gen/routePathing.js';

function distToSegSq(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-6) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

function hexToRgba(hex, alpha) {
  if (!hex || typeof hex !== 'string') return `rgba(120, 140, 160, ${alpha})`;
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(120, 140, 160, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export class WorldCanvasController {
  constructor(canvas, {
    isCampaign = false,
    onHoverCell = null,
    onBrushStroke = null,
    onSelectEntity = null,
    onViewChange = null,
    onPlaceEntity = null,
    onMoveEntity = null,
    onCreateRoute = null,
    onCreateTerritory = null,
    onEditVertex = null,
    onInsertVertex = null,
    onTerritoryBrush = null,
    onDraftChange = null,
  } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.isCampaign = isCampaign;
    this.onHoverCell = onHoverCell;
    this.onBrushStroke = onBrushStroke;
    this.onSelectEntity = onSelectEntity;
    this.onViewChange = onViewChange;
    this.onPlaceEntity = onPlaceEntity;
    this.onMoveEntity = onMoveEntity;
    this.onCreateRoute = onCreateRoute;
    this.onCreateTerritory = onCreateTerritory;
    this.onEditVertex = onEditVertex;
    this.onInsertVertex = onInsertVertex;
    this.onTerritoryBrush = onTerritoryBrush;
    this.onDraftChange = onDraftChange;

    this.world = null;
    this.selectedId = null;
    this.hoveredId = null;
    this.hoverWorldPt = null;
    this.toolMode = 'select';
    this.brushRadiusCells = 3;
    this.showProtectedOverlay = false;
    this.fantasyStyle = isCampaign;
    this.presentationMode = false;

    // Drafting & shape-editing state
    this.draftRouteStart = null; // { entityId: string|null, x, y }
    this.draftTerritoryPoints = []; // [{ x, y }, ...]
    this._activeDrag = null; // { kind: 'anchor'|'vertex', entityId, ringIdx, ptIdx }

    // Camera state: world coords at canvas center, and scale factor
    this.camX = 800;
    this.camY = 500;
    this.zoom = 0.65;
    this.minZoom = 0.15;
    this.maxZoom = 8.0;

    this._terrainCanvas = document.createElement('canvas');
    this._terrainCtx = this._terrainCanvas.getContext('2d');
    this._terrainDirty = true;
    this._terrainRev = 1;

    this._subTileCanvas = document.createElement('canvas');
    this._subTileCache = null; // { rev, subFactor, startCol, startRow, colsSpan, rowsSpan }
    this._hatchPatternCache = new Map();

    this._draggingPan = false;
    this._brushing = false;
    this._territoryBrushing = false;
    this._lastPointer = { x: 0, y: 0 };
    this._spaceDown = false;

    this._bindEvents();
  }

  focusPoint(wx, wy, targetZoom = null) {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
    this.camX = wx;
    this.camY = wy;
    if (targetZoom !== null && this.zoom < targetZoom) {
      this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, targetZoom));
    }
    if (this.onViewChange) this.onViewChange(this.zoom);
    this.render();
  }

  clearDrafts() {
    this.draftRouteStart = null;
    this.draftTerritoryPoints = [];
    this._activeDrag = null;
    this.render();
  }

  finishDraftTerritory() {
    if (this.draftTerritoryPoints.length >= 3 && this.onCreateTerritory) {
      const pts = [...this.draftTerritoryPoints];
      this.draftTerritoryPoints = [];
      this.onCreateTerritory(pts);
    }
  }

  setWorld(world, { rebuildTerrain = true } = {}) {
    this.world = world;
    if (rebuildTerrain) {
      this._terrainDirty = true;
      this._terrainRev += 1;
      this._subTileCache = null;
    }
    this.render();
  }

  markTerrainDirty() {
    this._terrainDirty = true;
    this._terrainRev += 1;
    this._subTileCache = null;
    this.render();
  }

  fitWorld() {
    if (!this.world) return;
    const w = this.world.worldGeo.width || 1600;
    const h = this.world.worldGeo.height || 1000;
    const rect = this.canvas.getBoundingClientRect();
    const cw = rect.width || this.canvas.width || 1000;
    const ch = rect.height || this.canvas.height || 650;
    this.camX = w / 2;
    this.camY = h / 2;
    this.zoom = Math.max(this.minZoom, Math.min((cw * 0.92) / w, (ch * 0.9) / h));
    if (this.onViewChange) this.onViewChange(this.zoom);
    this.render();
  }

  setZoom(nextZoom, anchorScreenX = null, anchorScreenY = null) {
    const clamped = Math.max(this.minZoom, Math.min(this.maxZoom, nextZoom));
    if (anchorScreenX !== null && anchorScreenY !== null) {
      const before = this.screenToWorld(anchorScreenX, anchorScreenY);
      this.zoom = clamped;
      const after = this.screenToWorld(anchorScreenX, anchorScreenY);
      this.camX += before.x - after.x;
      this.camY += before.y - after.y;
    } else {
      this.zoom = clamped;
    }
    if (this.onViewChange) this.onViewChange(this.zoom);
    this.render();
  }

  screenToWorld(sx, sy) {
    const cw = this.canvas.width / (window.devicePixelRatio || 1);
    const ch = this.canvas.height / (window.devicePixelRatio || 1);
    return {
      x: this.camX + (sx - cw / 2) / this.zoom,
      y: this.camY + (sy - ch / 2) / this.zoom,
    };
  }

  worldToScreen(wx, wy) {
    const cw = this.canvas.width / (window.devicePixelRatio || 1);
    const ch = this.canvas.height / (window.devicePixelRatio || 1);
    return {
      x: cw / 2 + (wx - this.camX) * this.zoom,
      y: ch / 2 + (wy - this.camY) * this.zoom,
    };
  }

  _bindEvents() {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        this._spaceDown = true;
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this._spaceDown = false;
    });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      this.setZoom(this.zoom * factor, sx, sy);
    }, { passive: false });

    this.canvas.addEventListener('pointerdown', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      this._lastPointer = { x: sx, y: sy };

      const wantsPan =
        e.button === 1 ||
        e.button === 2 ||
        this._spaceDown ||
        this.toolMode === 'select';

      if (!this._spaceDown && e.button === 0 && !this.isCampaign) {
        if (this.toolMode === 'place_settlement' || this.toolMode === 'place_site') {
          const wpt = this.screenToWorld(sx, sy);
          if (this.onPlaceEntity) {
            this.onPlaceEntity(this.toolMode === 'place_settlement' ? 'settlement' : 'site', wpt.x, wpt.y);
          }
          return;
        }

        if (this.toolMode === 'draw_route') {
          const wpt = this.screenToWorld(sx, sy);
          const anchorHit = this._hitTestAnchorOnly(sx, sy);
          const index = buildEntityIndex(this.world);
          const snapPt = anchorHit ? localToWorld(this.world, anchorHit.id, 0, 0, index) : wpt;
          const endpoint = { entityId: anchorHit?.entityType === 'settlement' ? anchorHit.id : null, x: snapPt.x, y: snapPt.y };
          if (!this.draftRouteStart) {
            this.draftRouteStart = endpoint;
            this.render();
          } else {
            const start = this.draftRouteStart;
            this.draftRouteStart = null;
            if (this.onCreateRoute) this.onCreateRoute(start, endpoint);
          }
          return;
        }

        if (this.toolMode === 'draw_territory') {
          const wpt = this.screenToWorld(sx, sy);
          if (this.draftTerritoryPoints.length >= 3) {
            const firstSp = this.worldToScreen(this.draftTerritoryPoints[0].x, this.draftTerritoryPoints[0].y);
            if (Math.hypot(firstSp.x - sx, firstSp.y - sy) <= 14) {
              this.finishDraftTerritory();
              return;
            }
          }
          this.draftTerritoryPoints.push({ x: Math.round(wpt.x), y: Math.round(wpt.y) });
          if (this.onDraftChange) this.onDraftChange();
          this.render();
          return;
        }

        if (this.toolMode === 'edit_shape') {
          const handleHit = this._hitTestEditHandle(sx, sy);
          if (handleHit) {
            if (handleHit.kind === 'midpoint' && this.onInsertVertex) {
              this.onInsertVertex(handleHit.entityId, handleHit.ringIdx, handleHit.insertIdx, handleHit.pt);
              return;
            }
            this._activeDrag = handleHit;
            this.canvas.setPointerCapture(e.pointerId);
            return;
          }
          const hitId = this._hitTestEntity(sx, sy);
          if (hitId && this.onSelectEntity) {
            this.onSelectEntity(hitId);
            return;
          }
          this._draggingPan = true;
          this.canvas.setPointerCapture(e.pointerId);
          return;
        }
      }

      if (!this._spaceDown && e.button === 0 && !this.isCampaign && (this.toolMode === 'paint_territory' || this.toolMode === 'erase_territory')) {
        if (this.onTerritoryBrush) {
          this._territoryBrushing = true;
          this.canvas.setPointerCapture(e.pointerId);
          const wpt = this.screenToWorld(sx, sy);
          this.onTerritoryBrush(wpt.x, wpt.y, {
            mode: this.toolMode === 'paint_territory' ? 'paint' : 'erase',
            phase: 'start',
          });
        }
        return;
      }

      if (wantsPan) {
        if (e.button === 0 && !this._spaceDown && this.toolMode === 'select') {
          const hitId = this._hitTestEntity(sx, sy);
          if (hitId && this.onSelectEntity) {
            this.onSelectEntity(hitId);
            return;
          }
        }
        this._draggingPan = true;
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }

      if (e.button === 0 && this.onBrushStroke) {
        this._brushing = true;
        this.canvas.setPointerCapture(e.pointerId);
        const wpt = this.screenToWorld(sx, sy);
        this.onBrushStroke(wpt.x, wpt.y, { phase: 'start', shiftKey: e.shiftKey });
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wpt = this.screenToWorld(sx, sy);
      this.hoverWorldPt = wpt;

      if (this._draggingPan) {
        const dx = sx - this._lastPointer.x;
        const dy = sy - this._lastPointer.y;
        this.camX -= dx / this.zoom;
        this.camY -= dy / this.zoom;
        this._lastPointer = { x: sx, y: sy };
        this.render();
        return;
      }

      if (this._activeDrag) {
        if (this._activeDrag.kind === 'anchor' && this.onMoveEntity) {
          this.onMoveEntity(this._activeDrag.entityId, wpt.x, wpt.y, 'move');
        } else if (this._activeDrag.kind === 'vertex' && this.onEditVertex) {
          this.onEditVertex(this._activeDrag.entityId, this._activeDrag.ringIdx, this._activeDrag.ptIdx, wpt.x, wpt.y, 'move');
        }
        this.render();
        return;
      }

      if (this._territoryBrushing && this.onTerritoryBrush) {
        this.onTerritoryBrush(wpt.x, wpt.y, {
          mode: this.toolMode === 'paint_territory' ? 'paint' : 'erase',
          phase: 'move',
        });
      }

      if (this._brushing && this.onBrushStroke) {
        this.onBrushStroke(wpt.x, wpt.y, { phase: 'move', shiftKey: e.shiftKey });
      }

      if (this.toolMode === 'select' || this.toolMode === 'edit_shape') {
        const hit = this._hitTestEntity(sx, sy);
        if (hit !== this.hoveredId) {
          this.hoveredId = hit;
        }
      } else {
        this.hoveredId = null;
      }

      if (this.onHoverCell && this.world) {
        this.onHoverCell(wpt.x, wpt.y);
      }
      this.render();
    });

    const endPointer = (e) => {
      if (this._activeDrag) {
        const rect = this.canvas.getBoundingClientRect();
        const wpt = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        if (this._activeDrag.kind === 'anchor' && this.onMoveEntity) {
          this.onMoveEntity(this._activeDrag.entityId, wpt.x, wpt.y, 'end');
        } else if (this._activeDrag.kind === 'vertex' && this.onEditVertex) {
          this.onEditVertex(this._activeDrag.entityId, this._activeDrag.ringIdx, this._activeDrag.ptIdx, wpt.x, wpt.y, 'end');
        }
        this._activeDrag = null;
      }
      if (this._territoryBrushing && this.onTerritoryBrush) {
        const rect = this.canvas.getBoundingClientRect();
        const wpt = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        this.onTerritoryBrush(wpt.x, wpt.y, {
          mode: this.toolMode === 'paint_territory' ? 'paint' : 'erase',
          phase: 'end',
        });
      }
      if (this._brushing && this.onBrushStroke) {
        const rect = this.canvas.getBoundingClientRect();
        const wpt = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        this.onBrushStroke(wpt.x, wpt.y, { phase: 'end', shiftKey: e.shiftKey });
      }
      this._draggingPan = false;
      this._brushing = false;
      this._territoryBrushing = false;
    };
    this.canvas.addEventListener('pointerup', endPointer);
    this.canvas.addEventListener('pointercancel', endPointer);
    this.canvas.addEventListener('dblclick', () => {
      if (this.toolMode === 'draw_territory') {
        this.finishDraftTerritory();
      }
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _hitTestAnchorOnly(sx, sy) {
    if (!this.world) return null;
    const index = buildEntityIndex(this.world);
    const candidates = [
      ...(this.world.settlements || []),
      ...(this.world.sites || []).filter((s) => s.transform?.anchorType === 'wilderness'),
    ];
    for (const ent of candidates) {
      if (this.presentationMode && (ent.knowledge?.gmOnly || !ent.knowledge?.revealed)) continue;
      const wpt = localToWorld(this.world, ent.id, 0, 0, index);
      const sp = this.worldToScreen(wpt.x, wpt.y);
      if (Math.hypot(sp.x - sx, sp.y - sy) <= 13) {
        return ent;
      }
    }
    return null;
  }

  _hitTestEditHandle(sx, sy) {
    if (!this.world || !this.selectedId) return null;
    const index = buildEntityIndex(this.world);
    const ent = index.get(this.selectedId);
    if (!ent) return null;

    if (ent.entityType === 'settlement' || (ent.entityType === 'site' && ent.transform?.anchorType === 'wilderness')) {
      const wpt = localToWorld(this.world, ent.id, 0, 0, index);
      const sp = this.worldToScreen(wpt.x, wpt.y);
      if (Math.hypot(sp.x - sx, sp.y - sy) <= 14) {
        return { kind: 'anchor', entityId: ent.id };
      }
    }

    if (ent.entityType === 'territory' && Array.isArray(ent.polygons)) {
      for (let rIdx = 0; rIdx < ent.polygons.length; rIdx += 1) {
        const ring = ent.polygons[rIdx];
        for (let pIdx = 0; pIdx < ring.length; pIdx += 1) {
          const sp = this.worldToScreen(ring[pIdx].x, ring[pIdx].y);
          if (Math.hypot(sp.x - sx, sp.y - sy) <= 10) {
            return { kind: 'vertex', entityId: ent.id, ringIdx: rIdx, ptIdx: pIdx };
          }
        }
        for (let pIdx = 0; pIdx < ring.length; pIdx += 1) {
          const a = ring[pIdx];
          const b = ring[(pIdx + 1) % ring.length];
          const mid = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) };
          const sp = this.worldToScreen(mid.x, mid.y);
          if (Math.hypot(sp.x - sx, sp.y - sy) <= 8) {
            return { kind: 'midpoint', entityId: ent.id, ringIdx: rIdx, insertIdx: pIdx + 1, pt: mid };
          }
        }
      }
    }

    if (ent.entityType === 'route' && Array.isArray(ent.waypoints)) {
      for (let pIdx = 0; pIdx < ent.waypoints.length; pIdx += 1) {
        const sp = this.worldToScreen(ent.waypoints[pIdx].x, ent.waypoints[pIdx].y);
        if (Math.hypot(sp.x - sx, sp.y - sy) <= 10) {
          return { kind: 'vertex', entityId: ent.id, ringIdx: 0, ptIdx: pIdx };
        }
      }
      for (let pIdx = 0; pIdx < ent.waypoints.length - 1; pIdx += 1) {
        const a = ent.waypoints[pIdx];
        const b = ent.waypoints[pIdx + 1];
        const mid = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) };
        const sp = this.worldToScreen(mid.x, mid.y);
        if (Math.hypot(sp.x - sx, sp.y - sy) <= 8) {
          return { kind: 'midpoint', entityId: ent.id, ringIdx: 0, insertIdx: pIdx + 1, pt: mid };
        }
      }
    }
    return null;
  }

  _hitTestEntity(sx, sy) {
    if (!this.world) return null;
    const anchor = this._hitTestAnchorOnly(sx, sy);
    if (anchor) return anchor.id;

    const wpt = this.screenToWorld(sx, sy);
    const maxRouteDistSq = (9 / this.zoom) ** 2;
    for (const route of this.world.routes || []) {
      if (this.presentationMode && (route.knowledge?.gmOnly || !route.knowledge?.revealed)) continue;
      const pts = route.waypoints || [];
      for (let i = 0; i < pts.length - 1; i += 1) {
        if (distToSegSq(wpt.x, wpt.y, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y) <= maxRouteDistSq) {
          return route.id;
        }
      }
    }

    for (const terr of this.world.territories || []) {
      if (this.presentationMode && (terr.knowledge?.gmOnly || !terr.knowledge?.revealed)) continue;
      if (pointInPolygons(wpt.x, wpt.y, terr.polygons)) {
        return terr.id;
      }
    }

    return null;
  }

  _rebuildTerrainBuffer() {
    const geo = this.world?.worldGeo;
    if (!geo || !geo.elevationGrid?.length) {
      this._terrainDirty = false;
      return;
    }
    const cols = geo.gridCols;
    const rows = geo.gridRows;
    this._terrainCanvas.width = cols;
    this._terrainCanvas.height = rows;

    const img = this._terrainCtx.createImageData(cols, rows);
    const data = img.data;
    const mtnTrans = this.world.meta?.worldGenParams?.mountainTransition ?? 0.55;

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

        // Central-difference NW->SE hillshade (bright on NW flanks, shaded on SE flanks)
        const nwVal = geo.elevationGrid[ym * cols + xm] ?? elev;
        const seVal = geo.elevationGrid[yp * cols + xp] ?? elev;
        const slopeNW = (seVal - nwVal) * 0.75;

        const shaded = shadeTerrainColor(rgb, elev, isWater, slopeNW, mtnTrans);
        const p = idx * 4;
        data[p] = shaded[0];
        data[p + 1] = shaded[1];
        data[p + 2] = shaded[2];
        data[p + 3] = 255;
      }
    }

    this._terrainCtx.putImageData(img, 0, 0);
    this._terrainDirty = false;
  }

  render() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(200, Math.floor(rect.width));
    const cssH = Math.max(200, Math.floor(rect.height));

    if (this.canvas.width !== cssW * dpr || this.canvas.height !== cssH * dpr) {
      this.canvas.width = cssW * dpr;
      this.canvas.height = cssH * dpr;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = DEEP_OCEAN_BG;
    ctx.fillRect(0, 0, cssW, cssH);

    if (!this.world) return;
    if (this._terrainDirty) this._rebuildTerrainBuffer();

    const geo = this.world.worldGeo;
    const w = geo.width || 1600;
    const h = geo.height || 1000;

    ctx.save();
    ctx.translate(cssW / 2, cssH / 2);
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-this.camX, -this.camY);

    // Hierarchical deterministic pixel-grid subdivision across zoom levels
    const subFactor = getSubdivisionFactor(this.zoom);
    if (geo.elevationGrid?.length) {
      if (subFactor === 1) {
        // Crisp world-zoom terrain pixels without full-map bilinear blur (V2 §13)
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this._terrainCanvas, 0, 0, w, h);
      } else {
        this._drawSubdividedTerrain(ctx, geo, cssW, cssH, subFactor);
      }
    }

    // Marching-squares coastlines with subtle shelf glow + crisp ink border
    if (geo.coastlines?.length) {
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const seg of geo.coastlines) {
        ctx.moveTo(seg.x1, seg.y1);
        ctx.lineTo(seg.x2, seg.y2);
      }
      ctx.strokeStyle = WATER_COLORS.shoreGlow;
      ctx.lineWidth = Math.max(1.4 / this.zoom, 2.8 / Math.sqrt(this.zoom));
      ctx.stroke();

      ctx.strokeStyle = WATER_COLORS.coastInk;
      ctx.lineWidth = Math.max(0.8 / this.zoom, 1.35 / Math.sqrt(this.zoom));
      ctx.stroke();
    }

    // Rivers
    if (geo.rivers?.length) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const riv of geo.rivers) {
        if (!riv.points || riv.points.length < 2) continue;
        ctx.strokeStyle = WATER_COLORS.riverBank;
        ctx.lineWidth = Math.max(2.2, 3.8 / Math.sqrt(this.zoom));
        this._strokePolyline(ctx, riv.points);

        ctx.strokeStyle = WATER_COLORS.riverStroke;
        ctx.lineWidth = Math.max(1.3, 2.3 / Math.sqrt(this.zoom));
        this._strokePolyline(ctx, riv.points);
      }
    }

    const index = buildEntityIndex(this.world);

    // Political territories (terrain stays primary; selected territory gets emphasized)
    const placedTerritoryLabels = this._drawTerritories(ctx, index);

    // Regional routes & crossings (bridges, ferries, passes)
    this._drawRoutes(ctx, index);

    // Protected cell hatch overlay when painting brushes
    if (this.showProtectedOverlay && (geo.protectedCells || geo.biomeOverrides)) {
      this._drawProtectedOverlay(ctx, geo);
    }

    // Lake labels at regional zoom & persistent Landmass names with dual hierarchy (V2 §13)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    this._drawLakesLabels(ctx, geo);
    this._drawLandmassLabels(ctx, index, placedTerritoryLabels);

    // Settlement & wilderness site anchors (black/white realization inversion)
    this._drawEntityAnchors(ctx, index);

    // Interactive vertex / drafting previews
    this._drawDraftsAndHandles(ctx, index);

    // Brush preview circle (for terrain brushes and territory paint/erase brushes)
    const isAnyBrush = ['land_sea', 'elevation', 'biome', 'blend', 'paint_territory', 'erase_territory'].includes(this.toolMode);
    if (isAnyBrush && this.hoverWorldPt) {
      const radiusWorld = this.brushRadiusCells * (geo.cellSize || 10);
      ctx.strokeStyle = this.toolMode === 'erase_territory' ? '#ff9494' : '#ffffff';
      ctx.lineWidth = 2 / this.zoom;
      ctx.setLineDash([5 / this.zoom, 4 / this.zoom]);
      ctx.beginPath();
      ctx.arc(this.hoverWorldPt.x, this.hoverWorldPt.y, radiusWorld, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();

    // Restrained fantasy overlay in Campaign mode (lat/long + subtle vignette)
    if (this.isCampaign && this.fantasyStyle) {
      this._drawFantasyOverlay(ctx, cssW, cssH);
    }
  }

  _strokePolyline(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
  }

  _drawSubdividedTerrain(ctx, geo, cssW, cssH, subFactor) {
    const cs = geo.cellSize || 4;
    const cols = geo.gridCols;
    const rows = geo.gridRows;
    const topLeft = this.screenToWorld(0, 0);
    const botRight = this.screenToWorld(cssW, cssH);

    const visStartCol = Math.max(0, Math.floor(topLeft.x / cs));
    const visEndCol = Math.min(cols, Math.ceil(botRight.x / cs));
    const visStartRow = Math.max(0, Math.floor(topLeft.y / cs));
    const visEndRow = Math.min(rows, Math.ceil(botRight.y / cs));
    if (visEndCol <= visStartCol || visEndRow <= visStartRow) return;

    const c = this._subTileCache;
    const cacheHit =
      c &&
      c.rev === this._terrainRev &&
      c.subFactor === subFactor &&
      visStartCol >= c.startCol &&
      visEndCol <= c.startCol + c.colsSpan &&
      visStartRow >= c.startRow &&
      visEndRow <= c.startRow + c.rowsSpan;

    if (!cacheHit) {
      const pad = 4;
      const startCol = Math.max(0, visStartCol - pad);
      const startRow = Math.max(0, visStartRow - pad);
      const endCol = Math.min(cols, visEndCol + pad);
      const endRow = Math.min(rows, visEndRow + pad);
      const colsSpan = endCol - startCol;
      const rowsSpan = endRow - startRow;

      renderSubdividedTerrainTile(this.world, this._subTileCanvas, {
        startCol,
        startRow,
        colsSpan,
        rowsSpan,
        subFactor,
      });
      this._subTileCache = {
        rev: this._terrainRev,
        subFactor,
        startCol,
        startRow,
        colsSpan,
        rowsSpan,
      };
    }

    const tile = this._subTileCache;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this._subTileCanvas,
      tile.startCol * cs,
      tile.startRow * cs,
      tile.colsSpan * cs,
      tile.rowsSpan * cs
    );
  }

  _drawProtectedOverlay(ctx, geo) {
    const cols = geo.gridCols;
    const cs = geo.cellSize;
    ctx.strokeStyle = 'rgba(185, 140, 255, 0.65)';
    ctx.lineWidth = 1 / this.zoom;
    const keys = new Set([
      ...Object.keys(geo.protectedCells || {}),
      ...Object.keys(geo.biomeOverrides || {}),
    ]);
    ctx.beginPath();
    for (const k of keys) {
      const idx = Number(k);
      const x = (idx % cols) * cs;
      const y = ((idx / cols) | 0) * cs;
      ctx.moveTo(x + 2, y + cs - 2);
      ctx.lineTo(x + cs - 2, y + 2);
    }
    ctx.stroke();
  }

  _getHatchPattern(colorHex) {
    const key = colorHex || '#b87644';
    if (this._hatchPatternCache.has(key)) return this._hatchPatternCache.get(key);
    const pCanvas = document.createElement('canvas');
    pCanvas.width = 16;
    pCanvas.height = 16;
    const pCtx = pCanvas.getContext('2d');
    pCtx.strokeStyle = hexToRgba(key, 0.35);
    pCtx.lineWidth = 2;
    pCtx.beginPath();
    pCtx.moveTo(-2, 18);
    pCtx.lineTo(18, -2);
    pCtx.moveTo(-2, 2);
    pCtx.lineTo(2, -2);
    pCtx.moveTo(14, 18);
    pCtx.lineTo(18, 14);
    pCtx.stroke();
    const pat = this.ctx.createPattern(pCanvas, 'repeat');
    this._hatchPatternCache.set(key, pat);
    return pat;
  }

  _drawTerritories(ctx, index) {
    const territories = this.world.territories || [];
    if (territories.length === 0) return [];

    const anySelected = territories.some((t) => t.id === this.selectedId);
    const placedLabels = [];
    const anchorPts = [
      ...(this.world.settlements || []),
      ...(this.world.sites || []).filter((s) => s.transform?.anchorType === 'wilderness'),
    ].map((e) => localToWorld(this.world, e.id, 0, 0, index));

    for (const terr of territories) {
      if (this.presentationMode && (terr.knowledge?.gmOnly || !terr.knowledge?.revealed)) continue;
      const rings = terr.polygons || [];
      if (rings.length === 0) continue;

      const isSelected = terr.id === this.selectedId;
      const isHover = terr.id === this.hoveredId;
      const hasReviewWarning = (terr.borderAttachments || []).some((a) => a.status === 'needs_review');
      const hasRiverAttachment = (terr.borderAttachments || []).some((a) => a.featureType === 'river');
      const baseColor = terr.colorHint || '#3672d9';

      ctx.save();
      ctx.beginPath();
      for (const ring of rings) {
        if (!Array.isArray(ring) || ring.length < 3) continue;
        ctx.moveTo(ring[0].x, ring[0].y);
        for (let i = 1; i < ring.length; i += 1) {
          ctx.lineTo(ring[i].x, ring[i].y);
        }
        ctx.closePath();
      }

      // Subtle distinct translucent fill so terrain remains readable underneath
      if (terr.patternHint === 'hatched' || terr.kind === 'disputed') {
        const pat = this._getHatchPattern(baseColor);
        if (pat) {
          ctx.fillStyle = pat;
          ctx.fill();
        }
        ctx.fillStyle = hexToRgba(baseColor, isSelected ? 0.2 : isHover ? 0.14 : 0.08);
        ctx.fill();
      } else {
        const fillAlpha = isSelected ? 0.24 : isHover ? 0.16 : anySelected ? 0.07 : 0.12;
        ctx.fillStyle = hexToRgba(baseColor, fillAlpha);
        ctx.fill();
      }

      // Spatial warning outline (yellow/black dashes per V2 §5) if border attachment needs review
      if (hasReviewWarning) {
        ctx.strokeStyle = '#181a1f';
        ctx.lineWidth = (isSelected ? 4.4 : 3.2) / Math.sqrt(this.zoom);
        ctx.stroke();
        ctx.strokeStyle = '#e6b84c';
        ctx.lineWidth = (isSelected ? 3.0 : 2.2) / Math.sqrt(this.zoom);
        ctx.setLineDash([7 / this.zoom, 5 / this.zoom]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        // High-contrast dark ink casing keeps colored realm border vivid over any biome
        ctx.strokeStyle = isSelected ? 'rgba(255, 255, 255, 0.85)' : 'rgba(12, 14, 20, 0.72)';
        ctx.lineWidth = (isSelected ? 4.6 : isHover ? 3.8 : 3.2) / Math.sqrt(this.zoom);
        ctx.stroke();

        // River-following border distinction (§13): subtle dark dashed outer indicator rather than pale yellow wash
        if (hasRiverAttachment) {
          ctx.strokeStyle = 'rgba(14, 22, 32, 0.55)';
          ctx.lineWidth = (isSelected ? 6.0 : 4.4) / Math.sqrt(this.zoom);
          ctx.setLineDash([4 / this.zoom, 6 / this.zoom]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        ctx.strokeStyle = isSelected
          ? '#ffd86b'
          : isHover
            ? '#ffffff'
            : hexToRgba(baseColor, 0.96);
        ctx.lineWidth = (isSelected ? 2.8 : isHover ? 2.3 : 2.0) / Math.sqrt(this.zoom);
        if (terr.kind === 'neutral' || terr.patternHint === 'dashed' || terr.kind === 'water') {
          ctx.setLineDash([8 / this.zoom, 5 / this.zoom]);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      // Political realm label (distinct from continent serif; collision-nudged away from dots & other labels)
      if (this.zoom <= 2.0 || isSelected) {
        const basePos = localToWorld(this.world, terr.id, 0, 0, index);
        const candidates = [
          { x: basePos.x, y: basePos.y },
          { x: basePos.x, y: basePos.y - 34 / Math.sqrt(this.zoom) },
          { x: basePos.x, y: basePos.y + 34 / Math.sqrt(this.zoom) },
          { x: basePos.x - 56 / Math.sqrt(this.zoom), y: basePos.y },
          { x: basePos.x + 56 / Math.sqrt(this.zoom), y: basePos.y },
          { x: basePos.x - 45 / Math.sqrt(this.zoom), y: basePos.y - 30 / Math.sqrt(this.zoom) },
          { x: basePos.x + 45 / Math.sqrt(this.zoom), y: basePos.y + 30 / Math.sqrt(this.zoom) },
        ];
        let bestPos = basePos;
        let bestScore = -Infinity;
        for (const c of candidates) {
          if (candidates.indexOf(c) > 0 && !pointInPolygons(c.x, c.y, rings)) continue;
          let minD = Infinity;
          for (const ap of anchorPts) minD = Math.min(minD, Math.hypot(c.x - ap.x, c.y - ap.y));
          for (const pl of placedLabels) minD = Math.min(minD, Math.hypot(c.x - pl.x, c.y - pl.y) * 0.9);
          const score = Math.min(minD, 145) - Math.hypot(c.x - basePos.x, c.y - basePos.y) * 0.12;
          if (score > bestScore) {
            bestScore = score;
            bestPos = c;
          }
        }
        placedLabels.push(bestPos);

        const label =
          this.presentationMode && terr.knowledge?.playerLabel
            ? terr.knowledge.playerLabel
            : terr.name;
        const fontPx = Math.max(10.5, 13 / Math.sqrt(this.zoom));
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.font = `700 ${fontPx}px "Segoe UI", system-ui, sans-serif`;
        ctx.strokeStyle = 'rgba(10, 12, 16, 0.92)';
        ctx.lineWidth = 3.5 / Math.sqrt(this.zoom);
        const upper = label.toUpperCase();
        ctx.strokeText(upper, bestPos.x, bestPos.y);
        // Subtle colored kingdom accent underline/tint while keeping high-contrast white/gold text
        ctx.fillStyle = isSelected ? '#ffe89c' : '#f7f4eb';
        ctx.fillText(upper, bestPos.x, bestPos.y);
        const tw = ctx.measureText(upper).width;
        ctx.strokeStyle = isSelected ? '#ffd86b' : hexToRgba(baseColor, 0.95);
        ctx.lineWidth = 2.0 / Math.sqrt(this.zoom);
        ctx.beginPath();
        ctx.moveTo(bestPos.x - tw * 0.42, bestPos.y + fontPx * 0.68);
        ctx.lineTo(bestPos.x + tw * 0.42, bestPos.y + fontPx * 0.68);
        ctx.stroke();
        ctx.restore();
      }
    }
    return placedLabels;
  }

  _drawLandmassLabels(ctx, index, placedTerritoryLabels = []) {
    const geo = this.world?.worldGeo;
    const anchorPts = [
      ...(this.world.settlements || []),
      ...(this.world.sites || []).filter((s) => s.transform?.anchorType === 'wilderness'),
    ].map((e) => localToWorld(this.world, e.id, 0, 0, index));

    for (const land of this.world.landmasses || []) {
      const lx = land.transform.x;
      const ly = land.transform.y;
      const bw = land.transform?.bounds?.width || 120;
      const bh = land.transform?.bounds?.height || 120;

      // Smart collision-avoidance placement so continent names ALWAYS persist cleanly alongside kingdom names
      const candOffsets =
        placedTerritoryLabels.length === 0 || bw < 180
          ? [[0, 0]]
          : [
              [0, -bh * 0.24],
              [0, bh * 0.24],
              [-bw * 0.22, -bh * 0.16],
              [bw * 0.22, -bh * 0.16],
              [-bw * 0.22, bh * 0.16],
              [bw * 0.22, bh * 0.16],
              [0, -bh * 0.34],
              [0, 0],
            ];

      let bestPt = { x: lx, y: ly };
      let bestScore = -Infinity;
      for (const [ox, oy] of candOffsets) {
        const px = lx + ox;
        const py = ly + oy;
        // Prefer spots over land if worldGeo exists
        let onLandBonus = 0;
        if (geo?.waterMask?.length) {
          const gx = Math.max(0, Math.min(geo.gridCols - 1, Math.floor(px / (geo.cellSize || 4))));
          const gy = Math.max(0, Math.min(geo.gridRows - 1, Math.floor(py / (geo.cellSize || 4))));
          onLandBonus = geo.waterMask[gy * geo.gridCols + gx] === 0 ? 40 : -35;
        }
        let minClearance = Infinity;
        for (const tl of placedTerritoryLabels) {
          minClearance = Math.min(minClearance, Math.hypot(px - tl.x, py - tl.y));
        }
        for (const ap of anchorPts) {
          minClearance = Math.min(minClearance, Math.hypot(px - ap.x, py - ap.y) * 1.15);
        }
        const score = (Number.isFinite(minClearance) ? Math.min(minClearance, 160) : 160) + onLandBonus - Math.hypot(ox, oy) * 0.08;
        if (score > bestScore) {
          bestScore = score;
          bestPt = { x: px, y: py };
        }
      }

      // Distinct geographic serif typography (wide-tracked italic serif vs. sans-serif political labels)
      const trackedName = land.name.length <= 18 ? land.name.split('').join(' ') : land.name;
      const fontPx = Math.max(14, 19 / Math.sqrt(this.zoom));
      ctx.save();
      ctx.font = `italic 700 ${fontPx}px Georgia, serif`;
      ctx.strokeStyle = 'rgba(10, 14, 20, 0.88)';
      ctx.lineWidth = Math.max(3.0, 4.4 / Math.sqrt(this.zoom));
      ctx.strokeText(trackedName, bestPt.x, bestPt.y);
      ctx.fillStyle = 'rgba(246, 240, 224, 0.94)';
      ctx.fillText(trackedName, bestPt.x, bestPt.y);
      ctx.restore();
    }
  }

  _drawRoutes(ctx, index) {
    const routes = this.world.routes || [];
    if (routes.length === 0) return;

    for (const route of routes) {
      if (this.presentationMode && (route.knowledge?.gmOnly || !route.knowledge?.revealed)) continue;
      let pts = route.waypoints;
      if (!Array.isArray(pts) || pts.length < 2) {
        if (route.fromId && route.toId) {
          pts = [
            localToWorld(this.world, route.fromId, 0, 0, index),
            localToWorld(this.world, route.toId, 0, 0, index),
          ];
        } else {
          continue;
        }
      }

      const isSelected = route.id === this.selectedId;
      const isHover = route.id === this.hoveredId;
      const needsReview = Boolean(route.fields?.needsReview);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (needsReview) {
        ctx.strokeStyle = '#181a1f';
        ctx.lineWidth = (isSelected ? 4.2 : 3.2) / Math.sqrt(this.zoom);
        this._strokePolyline(ctx, pts);
        ctx.strokeStyle = '#e6b84c';
        ctx.lineWidth = (isSelected ? 2.8 : 2.0) / Math.sqrt(this.zoom);
        ctx.setLineDash([6 / this.zoom, 5 / this.zoom]);
        this._strokePolyline(ctx, pts);
        ctx.setLineDash([]);
      } else {
        // Ink road casing
        ctx.strokeStyle = isSelected
          ? 'rgba(255, 216, 107, 0.9)'
          : this.isCampaign && this.fantasyStyle
            ? 'rgba(42, 28, 16, 0.72)'
            : 'rgba(18, 16, 14, 0.75)';
        ctx.lineWidth = (isSelected ? 4.2 : isHover ? 3.5 : 2.8) / Math.sqrt(this.zoom);
        this._strokePolyline(ctx, pts);

        // Road dashed inner stroke
        ctx.strokeStyle = isSelected
          ? '#fff2be'
          : isHover
            ? '#f8e6b8'
            : this.isCampaign && this.fantasyStyle
              ? '#b9935a'
              : '#dcc18e';
        ctx.lineWidth = (isSelected ? 2.2 : 1.6) / Math.sqrt(this.zoom);
        ctx.setLineDash([7 / this.zoom, 4 / this.zoom]);
        this._strokePolyline(ctx, pts);
        ctx.setLineDash([]);
      }

      // Crossings (bridge / ferry / pass) with non-color-only geometric symbols (§14)
      for (const cross of route.crossings || []) {
        const s = 5 / this.zoom;
        ctx.lineWidth = 1.8 / this.zoom;
        if (cross.type === 'bridge') {
          ctx.fillStyle = '#e8d4a6';
          ctx.strokeStyle = '#1b1610';
          ctx.beginPath();
          ctx.rect(cross.x - s, cross.y - s * 0.65, s * 2, s * 1.3);
          ctx.fill();
          ctx.stroke();
        } else if (cross.type === 'ferry') {
          ctx.fillStyle = '#8ad0ff';
          ctx.strokeStyle = '#102230';
          ctx.beginPath();
          ctx.moveTo(cross.x, cross.y - s);
          ctx.lineTo(cross.x + s, cross.y);
          ctx.lineTo(cross.x, cross.y + s);
          ctx.lineTo(cross.x - s, cross.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else if (cross.type === 'pass') {
          ctx.strokeStyle = '#f2e8cf';
          ctx.beginPath();
          ctx.moveTo(cross.x - s, cross.y + s * 0.6);
          ctx.lineTo(cross.x, cross.y - s * 0.7);
          ctx.lineTo(cross.x + s, cross.y + s * 0.6);
          ctx.stroke();
        }
      }

      if (isSelected || isHover || this.zoom >= 1.35) {
        const mid = pts[Math.floor(pts.length / 2)];
        const fontPx = 11 / this.zoom;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `italic 600 ${fontPx}px "Segoe UI", sans-serif`;
        ctx.strokeStyle = 'rgba(10, 12, 16, 0.88)';
        ctx.lineWidth = 2.8 / this.zoom;
        ctx.strokeText(route.name, mid.x, mid.y - 9 / this.zoom);
        ctx.fillStyle = isSelected ? '#ffd86b' : '#e6d7b8';
        ctx.fillText(route.name, mid.x, mid.y - 9 / this.zoom);
      }

      ctx.restore();
    }
  }

  _drawLakesLabels(ctx, geo) {
    if (this.zoom < 0.85 || !Array.isArray(geo.lakes)) return;
    const fontPx = 12 / this.zoom;
    ctx.save();
    ctx.font = `italic 500 ${fontPx}px Georgia, serif`;
    ctx.strokeStyle = 'rgba(12, 22, 34, 0.85)';
    ctx.lineWidth = 2.8 / this.zoom;
    ctx.fillStyle = 'rgba(205, 232, 250, 0.9)';
    for (const lake of geo.lakes) {
      if (!lake.center) continue;
      ctx.strokeText(lake.name, lake.center.x, lake.center.y);
      ctx.fillText(lake.name, lake.center.x, lake.center.y);
    }
    ctx.restore();
  }

  _drawEntityAnchors(ctx, index) {
    const items = [
      ...(this.world.settlements || []),
      ...(this.world.sites || []).filter((s) => s.transform?.anchorType === 'wilderness'),
    ];
    // Scale-invariant screen-size dots/icons across all subdivided terrain zoom levels (V2 §13)
    const r = 5.5 / this.zoom;
    for (const ent of items) {
      if (this.presentationMode && (ent.knowledge?.gmOnly || !ent.knowledge?.revealed)) continue;
      const wpt = localToWorld(this.world, ent.id, 0, 0, index);
      const isStub = ent.realization === 'stub';
      const isSelected = ent.id === this.selectedId;
      const isHover = ent.id === this.hoveredId;

      if (isSelected || isHover) {
        ctx.strokeStyle = isSelected ? '#ffd86b' : 'rgba(255,255,255,0.65)';
        ctx.lineWidth = (isSelected ? 2.5 : 1.75) / this.zoom;
        ctx.beginPath();
        ctx.arc(wpt.x, wpt.y, r + 4 / this.zoom, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Black dot w/ white outline for stub; white dot w/ black outline for realized (§13)
      ctx.fillStyle = isStub ? '#0d1015' : '#ffffff';
      ctx.strokeStyle = isStub ? '#ffffff' : '#0d1015';
      ctx.lineWidth = 2 / this.zoom;
      ctx.beginPath();
      if (ent.entityType === 'site') {
        if (ent.siteArchetype === 'dungeon' || ent.siteArchetype === 'cave') {
          ctx.moveTo(wpt.x, wpt.y - r * 1.15);
          ctx.lineTo(wpt.x + r * 1.15, wpt.y);
          ctx.lineTo(wpt.x, wpt.y + r * 1.15);
          ctx.lineTo(wpt.x - r * 1.15, wpt.y);
          ctx.closePath();
        } else {
          ctx.rect(wpt.x - r, wpt.y - r, r * 2, r * 2);
        }
      } else {
        ctx.arc(wpt.x, wpt.y, r, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();

      // Non-color distinction for capitals and fortified settlements
      if (ent.entityType === 'settlement' && ent.tags?.includes('CAPITAL')) {
        ctx.strokeStyle = '#ffd86b';
        ctx.lineWidth = 1.6 / this.zoom;
        ctx.beginPath();
        ctx.arc(wpt.x, wpt.y, r * 1.55, 0, Math.PI * 2);
        ctx.stroke();
      } else if (ent.entityType === 'settlement' && (ent.tags?.includes('FORTIFIED') || ent.purpose === 'fortress')) {
        ctx.strokeStyle = isStub ? '#ffffff' : '#0d1015';
        ctx.lineWidth = 1.2 / this.zoom;
        ctx.strokeRect(wpt.x - r * 1.35, wpt.y - r * 1.35, r * 2.7, r * 2.7);
      }

      const showLabel =
        isSelected ||
        isHover ||
        (ent.entityType === 'settlement' && this.zoom >= 0.78) ||
        (ent.entityType === 'site' && this.zoom >= 1.05);
      if (showLabel) {
        const label =
          this.presentationMode && ent.knowledge?.playerLabel
            ? ent.knowledge.playerLabel
            : ent.name;
        const fontPx = 12 / this.zoom;
        ctx.font = `600 ${fontPx}px "Segoe UI", sans-serif`;
        ctx.strokeStyle = 'rgba(10, 12, 16, 0.9)';
        ctx.lineWidth = 3 / this.zoom;
        ctx.strokeText(label, wpt.x, wpt.y - r - 8 / this.zoom);
        ctx.fillStyle = '#f5f7fa';
        ctx.fillText(label, wpt.x, wpt.y - r - 8 / this.zoom);
      }
    }
  }

  _drawDraftsAndHandles(ctx, index) {
    // Draft route line
    if (this.toolMode === 'draw_route' && this.draftRouteStart && this.hoverWorldPt) {
      ctx.save();
      ctx.strokeStyle = '#ffd86b';
      ctx.lineWidth = 2.5 / this.zoom;
      ctx.setLineDash([6 / this.zoom, 4 / this.zoom]);
      ctx.beginPath();
      ctx.moveTo(this.draftRouteStart.x, this.draftRouteStart.y);
      ctx.lineTo(this.hoverWorldPt.x, this.hoverWorldPt.y);
      ctx.stroke();
      ctx.restore();
    }

    // Draft territory polygon
    if (this.toolMode === 'draw_territory' && this.draftTerritoryPoints.length > 0) {
      const pts = this.draftTerritoryPoints;
      ctx.save();
      ctx.strokeStyle = '#ffd86b';
      ctx.fillStyle = 'rgba(255, 216, 107, 0.14)';
      ctx.lineWidth = 2.2 / this.zoom;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      if (this.hoverWorldPt) ctx.lineTo(this.hoverWorldPt.x, this.hoverWorldPt.y);
      ctx.stroke();
      const vr = 4.5 / this.zoom;
      ctx.fillStyle = '#ffd86b';
      for (const p of pts) {
        ctx.fillRect(p.x - vr, p.y - vr, vr * 2, vr * 2);
      }
      ctx.restore();
    }

    // Vertex & midpoint handles for selected entity in edit_shape mode
    if (this.toolMode === 'edit_shape' && this.selectedId) {
      const ent = index.get(this.selectedId);
      if (!ent) return;
      const vr = 4.5 / this.zoom;
      const mr = 3.2 / this.zoom;
      ctx.save();

      if (ent.entityType === 'territory' && Array.isArray(ent.polygons)) {
        for (const ring of ent.polygons) {
          for (let i = 0; i < ring.length; i += 1) {
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            ctx.fillStyle = 'rgba(104, 176, 255, 0.85)';
            ctx.beginPath();
            ctx.arc(mx, my, mr, 0, Math.PI * 2);
            ctx.fill();
          }
          for (const p of ring) {
            ctx.fillStyle = '#ffd86b';
            ctx.strokeStyle = '#11151b';
            ctx.lineWidth = 1.4 / this.zoom;
            ctx.fillRect(p.x - vr, p.y - vr, vr * 2, vr * 2);
            ctx.strokeRect(p.x - vr, p.y - vr, vr * 2, vr * 2);
          }
        }
      } else if (ent.entityType === 'route' && Array.isArray(ent.waypoints)) {
        for (let i = 0; i < ent.waypoints.length - 1; i += 1) {
          const a = ent.waypoints[i];
          const b = ent.waypoints[i + 1];
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          ctx.fillStyle = 'rgba(104, 176, 255, 0.85)';
          ctx.beginPath();
          ctx.arc(mx, my, mr, 0, Math.PI * 2);
          ctx.fill();
        }
        for (const p of ent.waypoints) {
          ctx.fillStyle = '#ffd86b';
          ctx.strokeStyle = '#11151b';
          ctx.lineWidth = 1.4 / this.zoom;
          ctx.fillRect(p.x - vr, p.y - vr, vr * 2, vr * 2);
          ctx.strokeRect(p.x - vr, p.y - vr, vr * 2, vr * 2);
        }
      }
      ctx.restore();
    }
  }

  _drawFantasyOverlay(ctx, cssW, cssH) {
    // Subtle restrained lat/long hairline & edge vignette
    ctx.save();
    ctx.strokeStyle = 'rgba(235, 220, 192, 0.14)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i += 1) {
      const y = (cssH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(cssW, y);
      ctx.stroke();
    }
    for (let i = 1; i <= 4; i += 1) {
      const x = (cssW * i) / 5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, cssH);
      ctx.stroke();
    }
    const grad = ctx.createRadialGradient(
      cssW / 2,
      cssH / 2,
      Math.min(cssW, cssH) * 0.35,
      cssW / 2,
      cssH / 2,
      Math.max(cssW, cssH) * 0.72
    );
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(18, 14, 10, 0.35)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.restore();
  }
}
