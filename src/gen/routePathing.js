/**
 * Shared terrain-aware route pathfinding, polygon geometry, border attachment
 * detection, and terrain-dependency flagging (zero circular dependencies).
 */

export function pointInRing(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInPolygons(px, py, polygons) {
  if (!Array.isArray(polygons)) return false;
  for (const ring of polygons) {
    if (Array.isArray(ring) && ring.length >= 3 && pointInRing(px, py, ring)) {
      return true;
    }
  }
  return false;
}

export function simplifyPolylineRDP(pts, tolerance) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];

  while (stack.length > 0) {
    const [aIdx, bIdx] = stack.pop();
    if (bIdx - aIdx <= 1) continue;
    const a = pts[aIdx];
    const b = pts[bIdx];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);

    let maxD = -1;
    let maxIdx = -1;
    for (let i = aIdx + 1; i < bIdx; i += 1) {
      const p = pts[i];
      const d =
        len > 1e-6
          ? Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len
          : Math.hypot(p.x - a.x, p.y - a.y);
      if (d > maxD) {
        maxD = d;
        maxIdx = i;
      }
    }
    if (maxD > tolerance && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([aIdx, maxIdx], [maxIdx, bIdx]);
    }
  }

  const out = [];
  for (let i = 0; i < pts.length; i += 1) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

export class PathHeap {
  constructor() {
    this.items = [];
  }
  push(cost, node) {
    this.items.push({ cost, node });
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[p].cost <= this.items[i].cost) break;
      const tmp = this.items[p];
      this.items[p] = this.items[i];
      this.items[i] = tmp;
      i = p;
    }
  }
  pop() {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      while (true) {
        let best = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < n && this.items[l].cost < this.items[best].cost) best = l;
        if (r < n && this.items[r].cost < this.items[best].cost) best = r;
        if (best === i) break;
        const tmp = this.items[i];
        this.items[i] = this.items[best];
        this.items[best] = tmp;
        i = best;
      }
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

/**
 * Compute a terrain-aware route polyline + bridge/ferry/pass crossings between two world coordinates.
 */
export function computeTerrainRoute(world, startPt, endPt, { allowFerry = true } = {}) {
  const geo = world?.worldGeo;
  if (!geo || !geo.elevationGrid?.length) {
    return {
      waypoints: [
        { x: Math.round(startPt.x), y: Math.round(startPt.y) },
        { x: Math.round(endPt.x), y: Math.round(endPt.y) },
      ],
      crossings: [],
    };
  }

  const step = 2;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize || 4;
  const cCols = Math.ceil(cols / step);
  const cRows = Math.ceil(rows / step);
  const total = cCols * cRows;

  const riverAtCoarse = new Map();
  for (const riv of geo.rivers || []) {
    for (const cIdx of riv.cellIndices || []) {
      const gx = cIdx % cols;
      const gy = (cIdx / cols) | 0;
      const cx = Math.min(cCols - 1, Math.floor(gx / step));
      const cy = Math.min(cRows - 1, Math.floor(gy / step));
      riverAtCoarse.set(cy * cCols + cx, riv.id);
    }
  }

  const toCoarse = (pt) => ({
    x: Math.max(0, Math.min(cCols - 1, Math.floor(pt.x / (cs * step)))),
    y: Math.max(0, Math.min(cRows - 1, Math.floor(pt.y / (cs * step)))),
  });
  const s = toCoarse(startPt);
  const t = toCoarse(endPt);
  const startNode = s.y * cCols + s.x;
  const endNode = t.y * cCols + t.x;

  const gScore = new Float64Array(total).fill(Infinity);
  const cameFrom = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const heap = new PathHeap();

  gScore[startNode] = 0;
  heap.push(Math.hypot(t.x - s.x, t.y - s.y), startNode);

  while (heap.size > 0) {
    const { node: u } = heap.pop();
    if (u === endNode) break;
    if (closed[u]) continue;
    closed[u] = 1;

    const ux = u % cCols;
    const uy = (u / cCols) | 0;
    const uElev = geo.elevationGrid[Math.min(rows - 1, uy * step) * cols + Math.min(cols - 1, ux * step)] ?? 0.4;

    for (let dy = -1; dy <= 1; dy += 1) {
      const ny = uy + dy;
      if (ny < 0 || ny >= cRows) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        const nx = ux + dx;
        if (nx < 0 || nx >= cCols) continue;
        const v = ny * cCols + nx;
        if (closed[v]) continue;

        const gx = Math.min(cols - 1, nx * step);
        const gy = Math.min(rows - 1, ny * step);
        const gIdx = gy * cols + gx;
        const w = geo.waterMask[gIdx] ?? 0;
        const elev = geo.elevationGrid[gIdx] ?? 0.4;
        const biome = geo.derivedBiomeGrid?.[gIdx] || 'plains';

        if (w > 0 && !allowFerry) continue;

        const dist = dx !== 0 && dy !== 0 ? 1.414 : 1.0;
        let stepCost = dist;
        if (w > 0) {
          stepCost *= elev < 0.24 ? 32 : 16;
        } else {
          const slope = Math.abs(elev - uElev);
          stepCost *= 1 + slope * 18 + Math.max(0, elev - 0.52) * 14;
          if (biome === 'mountain' || biome === 'snow') stepCost *= 2.4;
          else if (biome === 'wetland' || biome === 'dense_forest') stepCost *= 1.35;
          if (riverAtCoarse.has(v)) stepCost += 2.5;
        }

        const tentative = gScore[u] + stepCost;
        if (tentative + 1e-6 < gScore[v]) {
          gScore[v] = tentative;
          cameFrom[v] = u;
          const h = Math.hypot(t.x - nx, t.y - ny) * 0.95;
          heap.push(tentative + h, v);
        }
      }
    }
  }

  if (cameFrom[endNode] === -1 && startNode !== endNode) {
    return {
      waypoints: [
        { x: Math.round(startPt.x), y: Math.round(startPt.y) },
        { x: Math.round(endPt.x), y: Math.round(endPt.y) },
      ],
      crossings: [],
    };
  }

  const pathNodes = [];
  let cur = endNode;
  while (cur !== -1) {
    pathNodes.push(cur);
    if (cur === startNode) break;
    cur = cameFrom[cur];
  }
  pathNodes.reverse();

  const crossings = [];
  const seenBridgeRivs = new Set();
  let inFerry = false;
  let lastPassDist = -99;

  for (let i = 0; i < pathNodes.length; i += 1) {
    const n = pathNodes[i];
    const cx = n % cCols;
    const cy = (n / cCols) | 0;
    const gx = Math.min(cols - 1, cx * step);
    const gy = Math.min(rows - 1, cy * step);
    const gIdx = gy * cols + gx;
    const wx = Math.round((gx + 0.5) * cs);
    const wy = Math.round((gy + 0.5) * cs);
    const w = geo.waterMask[gIdx] ?? 0;
    const elev = geo.elevationGrid[gIdx] ?? 0;

    if (w > 0) {
      if (!inFerry) {
        inFerry = true;
        crossings.push({ type: 'ferry', x: wx, y: wy, featureId: null });
      }
    } else {
      inFerry = false;
      const rivId = riverAtCoarse.get(n);
      if (rivId && !seenBridgeRivs.has(rivId)) {
        seenBridgeRivs.add(rivId);
        crossings.push({ type: 'bridge', x: wx, y: wy, featureId: rivId });
      } else if (elev >= 0.58 && i - lastPassDist > 8) {
        lastPassDist = i;
        crossings.push({ type: 'pass', x: wx, y: wy, featureId: null });
      }
    }
  }

  const rawPts = pathNodes.map((n, idx) => {
    if (idx === 0) return { x: Math.round(startPt.x), y: Math.round(startPt.y) };
    if (idx === pathNodes.length - 1) return { x: Math.round(endPt.x), y: Math.round(endPt.y) };
    const cx = n % cCols;
    const cy = (n / cCols) | 0;
    return {
      x: Math.round((cx * step + step * 0.5) * cs),
      y: Math.round((cy * step + step * 0.5) * cs),
    };
  });

  const waypoints = simplifyPolylineRDP(rawPts, cs * 2.1);
  return { waypoints, crossings };
}

/**
 * Inspect polygon edges against authoritative worldGeo to produce explicit borderAttachments.
 */
export function detectBorderAttachments(world, polygons) {
  const geo = world?.worldGeo;
  if (!geo || !geo.elevationGrid?.length || !Array.isArray(polygons) || polygons.length === 0) {
    return [];
  }
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize || 4;

  const riverByCell = new Map();
  for (const riv of geo.rivers || []) {
    for (const cIdx of riv.cellIndices || []) {
      const rx = cIdx % cols;
      const ry = (cIdx / cols) | 0;
      for (let dy = -2; dy <= 2; dy += 1) {
        const ny = ry + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -2; dx <= 2; dx += 1) {
          const nx = rx + dx;
          if (nx < 0 || nx >= cols) continue;
          const nIdx = ny * cols + nx;
          if (!riverByCell.has(nIdx)) riverByCell.set(nIdx, riv.id);
        }
      }
    }
  }

  const riverAnchors = new Map();
  const coastAnchors = new Set();
  const ridgeAnchors = new Set();

  for (const ring of polygons) {
    for (const pt of ring) {
      const gx = Math.max(0, Math.min(cols - 1, Math.floor(pt.x / cs)));
      const gy = Math.max(0, Math.min(rows - 1, Math.floor(pt.y / cs)));
      const idx = gy * cols + gx;

      if (riverByCell.has(idx)) {
        const rId = riverByCell.get(idx);
        if (!riverAnchors.has(rId)) riverAnchors.set(rId, new Set());
        riverAnchors.get(rId).add(idx);
      }

      let nearWater = false;
      for (let dy = -2; dy <= 2 && !nearWater; dy += 1) {
        const ny = gy + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -2; dx <= 2; dx += 1) {
          const nx = gx + dx;
          if (nx < 0 || nx >= cols) continue;
          if (geo.waterMask[ny * cols + nx] > 0) {
            nearWater = true;
            break;
          }
        }
      }
      if (nearWater) coastAnchors.add(idx);
      if ((geo.elevationGrid[idx] ?? 0) >= 0.58) ridgeAnchors.add(idx);
    }
  }

  const attachments = [];
  for (const [rivId, cells] of riverAnchors.entries()) {
    if (cells.size >= 2) {
      attachments.push({
        id: `att_riv_${rivId}`,
        featureType: 'river',
        featureId: rivId,
        anchorCells: [...cells],
        status: 'attached',
      });
    }
  }
  if (coastAnchors.size >= 3) {
    attachments.push({
      id: 'att_coast',
      featureType: 'coast',
      featureId: 'coastline',
      anchorCells: [...coastAnchors],
      status: 'attached',
    });
  }
  if (ridgeAnchors.size >= 2) {
    attachments.push({
      id: 'att_ridge',
      featureType: 'ridge',
      featureId: 'highland_divide',
      anchorCells: [...ridgeAnchors],
      status: 'attached',
    });
  }

  return attachments;
}

/**
 * Inspect terrain cell edits and flag dependent territory borders & routes for review
 * WITHOUT silently detaching or dragging authored borders (§6).
 */
export function flagTerrainDependencies(world, editedCellIndices) {
  const geo = world?.worldGeo;
  if (!geo || !editedCellIndices || editedCellIndices.length === 0) return { flaggedCount: 0 };

  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cs = geo.cellSize || 4;
  const nearEdited = new Set();
  for (const idx of editedCellIndices) {
    const gx = idx % cols;
    const gy = (idx / cols) | 0;
    for (let dy = -2; dy <= 2; dy += 1) {
      const ny = gy + dy;
      if (ny < 0 || ny >= rows) continue;
      for (let dx = -2; dx <= 2; dx += 1) {
        const nx = gx + dx;
        if (nx < 0 || nx >= cols) continue;
        nearEdited.add(ny * cols + nx);
      }
    }
  }

  let flaggedCount = 0;

  for (const terr of world.territories || []) {
    if (!Array.isArray(terr.borderAttachments)) continue;
    for (const att of terr.borderAttachments) {
      if (att.status === 'needs_review') continue;
      if (att.featureType === 'open') continue;

      let touched = false;
      if (Array.isArray(att.anchorCells) && att.anchorCells.length > 0) {
        for (const cIdx of att.anchorCells) {
          if (nearEdited.has(cIdx)) {
            touched = true;
            break;
          }
        }
      } else if (Array.isArray(terr.polygons)) {
        for (const ring of terr.polygons) {
          for (const pt of ring) {
            const gx = Math.max(0, Math.min(cols - 1, Math.floor(pt.x / cs)));
            const gy = Math.max(0, Math.min(rows - 1, Math.floor(pt.y / cs)));
            if (nearEdited.has(gy * cols + gx)) {
              touched = true;
              break;
            }
          }
          if (touched) break;
        }
      }

      if (touched) {
        att.status = 'needs_review';
        flaggedCount += 1;
      }
    }
  }

  for (const route of world.routes || []) {
    if (!Array.isArray(route.waypoints) || route.waypoints.length < 2) continue;
    const hasFerry = (route.crossings || []).some((c) => c.type === 'ferry');
    if (hasFerry) continue;

    for (let i = 0; i < route.waypoints.length - 1; i += 1) {
      const a = route.waypoints[i];
      const b = route.waypoints[i + 1];
      const steps = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / cs));
      let hitEditedWater = false;
      for (let s = 0; s <= steps; s += 1) {
        const t = s / steps;
        const wx = a.x + (b.x - a.x) * t;
        const wy = a.y + (b.y - a.y) * t;
        const gx = Math.max(0, Math.min(cols - 1, Math.floor(wx / cs)));
        const gy = Math.max(0, Math.min(rows - 1, Math.floor(wy / cs)));
        const idx = gy * cols + gx;
        if (nearEdited.has(idx) && geo.waterMask[idx] > 0) {
          hitEditedWater = true;
          break;
        }
      }
      if (hitEditedWater) {
        if (!route.fields) route.fields = {};
        if (!route.fields.needsReview) {
          route.fields.needsReview = true;
          route.fields.reviewReason = 'Land terrain along this route was carved into water.';
          flaggedCount += 1;
        }
        break;
      }
    }
  }

  return { flaggedCount };
}
