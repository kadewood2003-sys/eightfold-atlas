/**
 * Authoritative River & Basin Lake Generator (Priority-Flood Hydrology).
 *
 * Guarantees:
 * - Strict cycle-free flow field rooted at ocean cells (zero loops, zero U-turns).
 * - Zero mid-land dead-ends: every river terminates cleanly at ocean, lake shore, or confluence.
 * - Dendritic tributary confluences via upstream flow accumulation.
 * - RDP chord simplification + 2-pass Chaikin smoothing for natural sweeping meanders.
 * - Respects protectedCells without carving destructive holes.
 */

import { createId } from '../core/ids.js';

const RIVER_SYLLABLES_A = ['Ash', 'Silver', 'Black', 'Cold', 'Alder', 'Reed', 'Mist', 'Oakhaven', 'Stone', 'Grey'];
const RIVER_SYLLABLES_B = ['water', 'brook', 'burn', 'flow', 'ford', 'run', 'river', 'rill'];

function makeRiverName(rng) {
  return `${rng.pick(RIVER_SYLLABLES_A)}${rng.pick(RIVER_SYLLABLES_B)}`;
}

/**
 * Compact binary min-heap for O(N log N) Priority-Flood drainage.
 */
class MinHeap {
  constructor(capacity) {
    this.keys = new Float32Array(capacity);
    this.vals = new Int32Array(capacity);
    this.size = 0;
  }

  push(key, val) {
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.keys[i] = this.keys[p];
      this.vals[i] = this.vals[p];
      i = p;
    }
    this.keys[i] = key;
    this.vals[i] = val;
  }

  pop() {
    const val = this.vals[0];
    const n = --this.size;
    if (n > 0) {
      const k = this.keys[n];
      const v = this.vals[n];
      let i = 0;
      const half = n >> 1;
      while (i < half) {
        let c = (i << 1) + 1;
        const r = c + 1;
        if (r < n && this.keys[r] < this.keys[c]) c = r;
        if (k <= this.keys[c]) break;
        this.keys[i] = this.keys[c];
        this.vals[i] = this.vals[c];
        i = c;
      }
      this.keys[i] = k;
      this.vals[i] = v;
    }
    return val;
  }
}

/**
 * Ramer-Douglas-Peucker simplification removes 1-cell D8 stair-step jitter
 * before Chaikin smoothing, preserving exact start and end anchors.
 */
function simplifyPolyline(pts, tolerance) {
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

    let maxDist = -1;
    let maxIdx = -1;
    for (let i = aIdx + 1; i < bIdx; i += 1) {
      const p = pts[i];
      const d =
        len > 1e-6
          ? Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len
          : Math.hypot(p.x - a.x, p.y - a.y);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > tolerance && maxIdx !== -1) {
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

/**
 * 2-pass Chaikin corner-cutting curve smoothing keeping exact start and end anchors.
 */
function smoothPolyline(pts, passes = 2) {
  if (pts.length <= 2) return pts;
  let current = pts;
  for (let p = 0; p < passes; p += 1) {
    const next = [current[0]];
    for (let i = 0; i < current.length - 1; i += 1) {
      const a = current[i];
      const b = current[i + 1];
      if (i > 0) {
        next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
      }
      if (i < current.length - 2) {
        next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
    }
    next.push(current[current.length - 1]);
    current = next;
  }
  return current;
}

/**
 * Compute cycle-free Priority-Flood drainage DAG rooted at ocean cells (waterMask === 1).
 */
function computeHydrologyField(geo) {
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const total = cols * rows;
  const elev = geo.elevationGrid;
  const water = geo.waterMask;

  const visited = new Uint8Array(total);
  const spillElev = new Float32Array(total);
  const basinDepth = new Float32Array(total);
  const flowTo = new Int32Array(total).fill(-1);
  const order = new Int32Array(total);
  let orderCount = 0;

  const heap = new MinHeap(total);

  for (let i = 0; i < total; i += 1) {
    if (water[i] === 1) {
      visited[i] = 1;
      spillElev[i] = 0;
      heap.push(0, i);
    }
  }

  // Edge fallback if an all-land custom map has zero ocean cells
  if (heap.size === 0) {
    for (let x = 0; x < cols; x += 1) {
      for (const idx of [x, (rows - 1) * cols + x]) {
        if (!visited[idx]) {
          visited[idx] = 1;
          spillElev[idx] = elev[idx];
          heap.push(elev[idx], idx);
        }
      }
    }
  }

  while (heap.size > 0) {
    const u = heap.pop();
    order[orderCount++] = u;
    const ux = u % cols;
    const uy = (u / cols) | 0;
    const uSpill = spillElev[u];

    for (let dy = -1; dy <= 1; dy += 1) {
      const ny = uy + dy;
      if (ny < 0 || ny >= rows) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        const nx = ux + dx;
        if (nx < 0 || nx >= cols) continue;
        const v = ny * cols + nx;
        if (visited[v]) continue;

        visited[v] = 1;
        flowTo[v] = u;
        const stepEps = dx !== 0 && dy !== 0 ? 1.414e-4 : 1.0e-4;
        const rawElev = elev[v] ?? 0.35;
        const vSpill = Math.max(rawElev, uSpill + stepEps);
        spillElev[v] = vSpill;
        basinDepth[v] = Math.max(0, uSpill - rawElev);
        heap.push(vSpill, v);
      }
    }
  }

  // Refine flowTo to steepest strictly-decreasing spillElev neighbor (preserves strict DAG)
  for (let i = 0; i < orderCount; i += 1) {
    const v = order[i];
    if (water[v] === 1) continue;
    const vx = v % cols;
    const vy = (v / cols) | 0;
    const vSpill = spillElev[v];
    let bestTarget = flowTo[v];
    let bestDrop = 0;

    for (let dy = -1; dy <= 1; dy += 1) {
      const ny = vy + dy;
      if (ny < 0 || ny >= rows) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        const nx = vx + dx;
        if (nx < 0 || nx >= cols) continue;
        const n = ny * cols + nx;
        if (spillElev[n] >= vSpill) continue;
        const dist = dx !== 0 && dy !== 0 ? 1.414 : 1.0;
        const drop = (vSpill - spillElev[n]) / dist;
        if (drop > bestDrop) {
          bestDrop = drop;
          bestTarget = n;
        }
      }
    }
    flowTo[v] = bestTarget;
  }

  // Compute upstream flow accumulation in reverse topological order
  const accum = new Int32Array(total).fill(1);
  for (let i = orderCount - 1; i >= 0; i -= 1) {
    const u = order[i];
    if (water[u] === 1) continue;
    const p = flowTo[u];
    if (p >= 0) {
      accum[p] += accum[u];
    }
  }

  return { flowTo, accum, basinDepth, spillElev };
}

/**
 * Form smooth rounded basin lakes in genuine topographic depressions.
 */
function formBasinLakes(geo, accum, basinDepth, params, rng) {
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cellSize = geo.cellSize;
  const lakeChance = params.inlandLakes ?? 0.45;
  const maxLakes = Math.round(lakeChance * 4);
  if (maxLakes <= 0) return [];

  const marginX = Math.max(12, Math.round(cols * 0.1));
  const marginY = Math.max(12, Math.round(rows * 0.1));

  const basinCandidates = [];
  for (let y = marginY; y < rows - marginY; y += 2) {
    for (let x = marginX; x < cols - marginX; x += 2) {
      const idx = y * cols + x;
      if (
        geo.waterMask[idx] === 0 &&
        !geo.protectedCells?.[idx] &&
        basinDepth[idx] >= 0.008 &&
        accum[idx] >= 25 &&
        geo.elevationGrid[idx] <= 0.64
      ) {
        basinCandidates.push({
          idx,
          x,
          y,
          score: basinDepth[idx] * 40 + Math.log2(accum[idx]),
        });
      }
    }
  }

  basinCandidates.sort((a, b) => b.score - a.score);
  const lakes = [];
  const minLakeDist = Math.max(28, Math.round(cols * 0.12));

  for (const cand of basinCandidates) {
    if (lakes.length >= maxLakes) break;
    if (lakes.some((l) => Math.hypot(l.gx - cand.x, l.gy - cand.y) < minLakeDist)) continue;

    // Form organic multi-lobe inland basin scaled cleanly to grid resolution
    const resScale = Math.max(1, Math.min(2.0, 8 / Math.max(2, cellSize)));
    const radX = (3.4 + rng.nextFloat() * 2.2) * resScale;
    const radY = (2.7 + rng.nextFloat() * 1.8) * resScale;
    const phase = rng.nextFloat() * Math.PI * 2;
    const rot = rng.nextFloat() * Math.PI;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const rCeil = Math.ceil(Math.max(radX, radY) * 1.25) + 2;

    let touchesOcean = false;
    const pendingCells = [];
    for (let dy = -rCeil; dy <= rCeil && !touchesOcean; dy += 1) {
      const gy = cand.y + dy;
      if (gy < 6 || gy >= rows - 6) continue;
      for (let dx = -rCeil; dx <= rCeil; dx += 1) {
        const gx = cand.x + dx;
        if (gx < 6 || gx >= cols - 6) continue;
        const idx = gy * cols + gx;
        const rdx = dx * cosR - dy * sinR;
        const rdy = dx * sinR + dy * cosR;
        const ang = Math.atan2(rdy, rdx);
        const lobe = 0.82 + 0.22 * Math.sin(ang * 2 + phase) + 0.11 * Math.cos(ang * 3 - phase);
        const normDist = Math.hypot(rdx / (radX * lobe), rdy / (radY * lobe));
        if (normDist <= 1.28 && geo.waterMask[idx] === 1) {
          touchesOcean = true;
          break;
        }
        if (
          normDist <= 1.0 &&
          geo.waterMask[idx] === 0 &&
          !geo.protectedCells?.[idx] &&
          geo.elevationGrid[idx] <= 0.65
        ) {
          pendingCells.push({ idx, normDist });
        }
      }
    }

    const minLakeCells = Math.max(10, Math.round(28 * (4 / Math.max(2, cellSize))));
    if (touchesOcean || pendingCells.length < minLakeCells) continue;

    const cellIndices = [];
    for (const cell of pendingCells) {
      geo.waterMask[cell.idx] = 2;
      // Smooth bathymetry from deeper center (0.14) to shallow shore (0.33)
      geo.elevationGrid[cell.idx] = Math.round((0.14 + 0.19 * cell.normDist) * 1000) / 1000;
      cellIndices.push(cell.idx);
    }

    lakes.push({
      id: createId('lake', rng),
      name: `${makeRiverName(rng)} Mere`,
      gx: cand.x,
      gy: cand.y,
      center: { x: (cand.x + 0.5) * cellSize, y: (cand.y + 0.5) * cellSize },
      cellIndices,
    });
  }

  return lakes;
}

/**
 * Generate authoritative rivers and inland lakes onto world.worldGeo.
 */
export function generateRiversAndLakes(world, params, rng) {
  const geo = world.worldGeo;
  const cols = geo.gridCols;
  const rows = geo.gridRows;
  const cellSize = geo.cellSize;
  const elev = geo.elevationGrid;
  const water = geo.waterMask;

  for (let i = 0; i < water.length; i += 1) {
    if (water[i] === 2 && !geo.protectedCells?.[i]) {
      water[i] = 0;
    }
  }
  geo.rivers = [];
  geo.lakes = [];

  const targetCount = Math.max(0, Math.round((params.riverAbundance ?? 0.6) * 16));
  if (targetCount === 0) return;

  const { flowTo, accum, basinDepth, spillElev } = computeHydrologyField(geo);
  geo.lakes = formBasinLakes(geo, accum, basinDepth, params, rng);

  const marginX = Math.max(8, Math.round(cols * 0.08));
  const marginY = Math.max(8, Math.round(rows * 0.08));

  const riverOwner = new Int32Array(cols * rows).fill(-1);
  const riverList = [];

  const commitPath = (pathCells, outletType, nameOverride = null) => {
    const riverIdx = riverList.length;
    for (let i = 0; i < pathCells.length - 1; i += 1) {
      riverOwner[pathCells[i]] = riverIdx;
    }
    const rawPts = pathCells.map((cIdx) => ({
      x: ((cIdx % cols) + 0.5) * cellSize,
      y: (((cIdx / cols) | 0) + 0.5) * cellSize,
    }));
    const simplified = simplifyPolyline(rawPts, cellSize * 0.55);
    if (simplified.length < 3 && rawPts.length >= 3) {
      simplified.splice(1, 0, rawPts[Math.floor(rawPts.length / 2)]);
    }
    const points = smoothPolyline(simplified, 2);
    const firstIdx = pathCells[0];
    const lastIdx = pathCells[pathCells.length - 1];
    riverList.push({
      id: createId('riv', rng),
      name: nameOverride || makeRiverName(rng),
      outletType,
      source: { gx: firstIdx % cols, gy: (firstIdx / cols) | 0, x: points[0].x, y: points[0].y },
      outlet: {
        gx: lastIdx % cols,
        gy: (lastIdx / cols) | 0,
        x: points[points.length - 1].x,
        y: points[points.length - 1].y,
      },
      cellIndices: pathCells,
      points,
    });
  };

  // Trace natural outflow rivers from each basin lake's lowest rim spill cell to ocean/confluence
  for (const lake of geo.lakes) {
    const lakeSet = new Set(lake.cellIndices);
    let bestRim = -1;
    let bestRimSpill = Infinity;
    for (const cIdx of lake.cellIndices) {
      const cx = cIdx % cols;
      const cy = (cIdx / cols) | 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 1 || nx >= cols - 1 || ny < 1 || ny >= rows - 1) continue;
          const nIdx = ny * cols + nx;
          if (lakeSet.has(nIdx) || water[nIdx] === 2) continue;
          if (spillElev[nIdx] < bestRimSpill) {
            bestRimSpill = spillElev[nIdx];
            bestRim = nIdx;
          }
        }
      }
    }
    if (bestRim === -1) continue;

    const outPath = [];
    let cur = bestRim;
    let outType = null;
    for (let step = 0; step < cols + rows; step += 1) {
      outPath.push(cur);
      if (water[cur] === 1) {
        outType = 'ocean';
        break;
      }
      if (water[cur] === 2 && !lakeSet.has(cur)) {
        outType = 'lake';
        break;
      }
      if (step > 0 && riverOwner[cur] !== -1) {
        outType = 'confluence';
        break;
      }
      const next = flowTo[cur];
      if (next < 0 || next === cur || lakeSet.has(next)) break;
      cur = next;
    }
    if (outType && outPath.length >= 6) {
      commitPath(outPath, outType, `${lake.name.replace(/ Mere$/, '')} Outflow`);
    }
  }

  // Choose plausible highland/mountain catchment heads (not isolated coastal pixels)
  const sources = [];
  for (let y = marginY; y < rows - marginY; y += 2) {
    for (let x = marginX; x < cols - marginX; x += 2) {
      const idx = y * cols + x;
      if (water[idx] === 0 && elev[idx] >= 0.52 && elev[idx] <= 0.88 && accum[idx] >= 10) {
        sources.push({
          idx,
          x,
          y,
          score: elev[idx] * 1.4 + Math.min(0.6, Math.log2(accum[idx]) * 0.08),
        });
      }
    }
  }

  sources.sort((a, b) => b.score - a.score);

  const minSourceDist = Math.max(24, Math.round(cols * 0.075));
  const minRiverCells = Math.max(16, Math.round(cols * 0.04));

  for (let c = 0; c < sources.length && riverList.length < targetCount; c += 2) {
    const start = sources[c];
    if (!start) continue;

    if (riverOwner[start.idx] !== -1) continue;
    let tooClose = false;
    for (const r of riverList) {
      if (Math.hypot(r.source.gx - start.x, r.source.gy - start.y) < minSourceDist) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const pathCells = [];
    let cur = start.idx;
    let outletType = null;
    const maxSteps = cols + rows;

    for (let step = 0; step < maxSteps; step += 1) {
      pathCells.push(cur);

      if (water[cur] > 0) {
        outletType = water[cur] === 1 ? 'ocean' : 'lake';
        break;
      }

      if (step > 0 && riverOwner[cur] !== -1) {
        outletType = 'confluence';
        break;
      }

      const next = flowTo[cur];
      if (next < 0 || next === cur) break;
      cur = next;
    }

    if (!outletType) continue;
    const minLen = outletType === 'confluence' ? Math.max(12, Math.round(minRiverCells * 0.7)) : minRiverCells;
    if (pathCells.length < minLen) continue;

    commitPath(pathCells, outletType);
  }

  geo.rivers = riverList;
}
