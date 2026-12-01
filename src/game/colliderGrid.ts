import type {
  BoxCollider,
  CircleCollider,
  SegmentCollider,
  WorldColliders,
} from '../engine/WorldBuilder';
import {
  resolveCircleAABB,
  resolveCircleCircle,
  resolveCircleOBB,
  resolveCircleSegment,
  segmentIntersectsAABB,
  segmentIntersectsOBB,
  segmentsIntersect2D,
} from './collision';

const CELL_SIZE = 8;
const INV_CELL = 1 / CELL_SIZE;

interface BoxEntry {
  col: BoxCollider;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  isAligned: boolean;
  aabbX: number;
  aabbZ: number;
}

interface SegEntry {
  col: SegmentCollider;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface CircleEntry {
  col: CircleCollider;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export class ColliderSpatialGrid {
  private originX = 0;
  private originZ = 0;
  private cols = 1;
  private rows = 1;
  private builtBoxCount = -1;
  private builtSegCount = -1;
  private builtCircleCount = -1;

  private boxEntries: BoxEntry[] = [];
  private segEntries: SegEntry[] = [];
  private circleEntries: CircleEntry[] = [];

  private boxCells: number[][] = [];
  private segCells: number[][] = [];
  private circleCells: number[][] = [];

  private boxStamps = new Uint32Array(0);
  private segStamps = new Uint32Array(0);
  private circleStamps = new Uint32Array(0);
  private stamp = 1;

  constructor(colliders: WorldColliders) {
    this.rebuild(colliders);
  }

  public ensureUpToDate(colliders: WorldColliders): void {
    if (
      this.builtBoxCount !== colliders.boxes.length ||
      this.builtSegCount !== colliders.segments.length ||
      this.builtCircleCount !== colliders.circles.length
    ) {
      this.rebuild(colliders);
    }
  }

  private rebuild(colliders: WorldColliders): void {
    const b = colliders.bounds;
    const minX = Math.floor(b.minX - 8);
    const maxX = Math.ceil(b.maxX + 8);
    const minZ = Math.floor(b.minZ - 8);
    const maxZ = Math.ceil(b.maxZ + 8);

    this.originX = minX;
    this.originZ = minZ;
    this.cols = Math.max(1, Math.ceil((maxX - minX) * INV_CELL));
    this.rows = Math.max(1, Math.ceil((maxZ - minZ) * INV_CELL));
    const totalCells = this.cols * this.rows;

    this.boxCells = Array.from({ length: totalCells }, () => []);
    this.segCells = Array.from({ length: totalCells }, () => []);
    this.circleCells = Array.from({ length: totalCells }, () => []);

    this.boxEntries = colliders.boxes.map((col) => {
      const isAligned = Math.abs(col.rotationY) < 0.001;
      const hw = col.w * 0.5;
      const hd = col.d * 0.5;
      let extX = hw;
      let extZ = hd;
      if (!isAligned) {
        const c = Math.abs(Math.cos(col.rotationY));
        const s = Math.abs(Math.sin(col.rotationY));
        extX = hw * c + hd * s;
        extZ = hw * s + hd * c;
      }
      return {
        col,
        minX: col.x - extX,
        maxX: col.x + extX,
        minZ: col.z - extZ,
        maxZ: col.z + extZ,
        isAligned,
        aabbX: col.x - hw,
        aabbZ: col.z - hd,
      };
    });

    this.segEntries = colliders.segments.map((col) => ({
      col,
      minX: Math.min(col.x1, col.x2) - col.halfThickness,
      maxX: Math.max(col.x1, col.x2) + col.halfThickness,
      minZ: Math.min(col.z1, col.z2) - col.halfThickness,
      maxZ: Math.max(col.z1, col.z2) + col.halfThickness,
    }));

    this.circleEntries = colliders.circles.map((col) => ({
      col,
      minX: col.x - col.radius,
      maxX: col.x + col.radius,
      minZ: col.z - col.radius,
      maxZ: col.z + col.radius,
    }));

    this.boxStamps = new Uint32Array(this.boxEntries.length);
    this.segStamps = new Uint32Array(this.segEntries.length);
    this.circleStamps = new Uint32Array(this.circleEntries.length);
    this.stamp = 1;

    this.insertIntoCells(this.boxEntries, this.boxCells);
    this.insertIntoCells(this.segEntries, this.segCells);
    this.insertIntoCells(this.circleEntries, this.circleCells);

    this.builtBoxCount = colliders.boxes.length;
    this.builtSegCount = colliders.segments.length;
    this.builtCircleCount = colliders.circles.length;
  }

  private insertIntoCells(
    entries: { minX: number; maxX: number; minZ: number; maxZ: number }[],
    cells: number[][]
  ): void {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const x0 = Math.max(0, Math.min(this.cols - 1, Math.floor((e.minX - this.originX) * INV_CELL)));
      const x1 = Math.max(0, Math.min(this.cols - 1, Math.floor((e.maxX - this.originX) * INV_CELL)));
      const z0 = Math.max(0, Math.min(this.rows - 1, Math.floor((e.minZ - this.originZ) * INV_CELL)));
      const z1 = Math.max(0, Math.min(this.rows - 1, Math.floor((e.maxZ - this.originZ) * INV_CELL)));
      for (let gz = z0; gz <= z1; gz++) {
        const rowOff = gz * this.cols;
        for (let gx = x0; gx <= x1; gx++) {
          cells[rowOff + gx].push(i);
        }
      }
    }
  }

  private nextStamp(): number {
    this.stamp += 1;
    if (this.stamp >= 0xfffffff0) {
      this.boxStamps.fill(0);
      this.segStamps.fill(0);
      this.circleStamps.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }

  public resolveCircleWorld(
    x: number,
    z: number,
    r: number,
    out: { x: number; z: number }
  ): void {
    let cx = x;
    let cz = z;
    const x0 = Math.max(0, Math.min(this.cols - 1, Math.floor((cx - r - 0.15 - this.originX) * INV_CELL)));
    const x1 = Math.max(0, Math.min(this.cols - 1, Math.floor((cx + r + 0.15 - this.originX) * INV_CELL)));
    const z0 = Math.max(0, Math.min(this.rows - 1, Math.floor((cz - r - 0.15 - this.originZ) * INV_CELL)));
    const z1 = Math.max(0, Math.min(this.rows - 1, Math.floor((cz + r + 0.15 - this.originZ) * INV_CELL)));

    const st = this.nextStamp();

    for (let gz = z0; gz <= z1; gz++) {
      const rowOff = gz * this.cols;
      for (let gx = x0; gx <= x1; gx++) {
        const cellIdx = rowOff + gx;

        const bList = this.boxCells[cellIdx];
        for (let i = 0; i < bList.length; i++) {
          const idx = bList[i];
          if (this.boxStamps[idx] === st) continue;
          this.boxStamps[idx] = st;
          const entry = this.boxEntries[idx];
          const b = entry.col;
          if (b.active === false) continue;
          if (cx + r < entry.minX || cx - r > entry.maxX || cz + r < entry.minZ || cz - r > entry.maxZ) {
            continue;
          }
          const res = entry.isAligned
            ? resolveCircleAABB(cx, cz, r, entry.aabbX, entry.aabbZ, b.w, b.d)
            : resolveCircleOBB(cx, cz, r, b.x, b.z, b.w, b.d, -b.rotationY);
          cx = res.x;
          cz = res.y;
        }

        const sList = this.segCells[cellIdx];
        for (let i = 0; i < sList.length; i++) {
          const idx = sList[i];
          if (this.segStamps[idx] === st) continue;
          this.segStamps[idx] = st;
          const entry = this.segEntries[idx];
          const seg = entry.col;
          if (seg.active === false) continue;
          if (cx + r < entry.minX || cx - r > entry.maxX || cz + r < entry.minZ || cz - r > entry.maxZ) {
            continue;
          }
          const res = resolveCircleSegment(cx, cz, r, seg.x1, seg.z1, seg.x2, seg.z2, seg.halfThickness);
          cx = res.x;
          cz = res.y;
        }

        const cList = this.circleCells[cellIdx];
        for (let i = 0; i < cList.length; i++) {
          const idx = cList[i];
          if (this.circleStamps[idx] === st) continue;
          this.circleStamps[idx] = st;
          const c = this.circleEntries[idx].col;
          const sumR = r + c.radius;
          const dx = cx - c.x;
          const dz = cz - c.z;
          if (dx * dx + dz * dz >= sumR * sumR) continue;
          const res = resolveCircleCircle(cx, cz, r, c.x, c.z, c.radius);
          cx = res.x;
          cz = res.y;
        }
      }
    }

    out.x = cx;
    out.z = cz;
  }

  public isPointBlockedWorld(px: number, pz: number, r: number): boolean {
    const x0 = Math.max(0, Math.min(this.cols - 1, Math.floor((px - r - this.originX) * INV_CELL)));
    const x1 = Math.max(0, Math.min(this.cols - 1, Math.floor((px + r - this.originX) * INV_CELL)));
    const z0 = Math.max(0, Math.min(this.rows - 1, Math.floor((pz - r - this.originZ) * INV_CELL)));
    const z1 = Math.max(0, Math.min(this.rows - 1, Math.floor((pz + r - this.originZ) * INV_CELL)));

    const st = this.nextStamp();

    for (let gz = z0; gz <= z1; gz++) {
      const rowOff = gz * this.cols;
      for (let gx = x0; gx <= x1; gx++) {
        const cellIdx = rowOff + gx;

        const bList = this.boxCells[cellIdx];
        for (let i = 0; i < bList.length; i++) {
          const idx = bList[i];
          if (this.boxStamps[idx] === st) continue;
          this.boxStamps[idx] = st;
          const entry = this.boxEntries[idx];
          const b = entry.col;
          if (b.active === false) continue;
          if (px + r < entry.minX || px - r > entry.maxX || pz + r < entry.minZ || pz - r > entry.maxZ) {
            continue;
          }
          const res = entry.isAligned
            ? resolveCircleAABB(px, pz, r, entry.aabbX, entry.aabbZ, b.w, b.d)
            : resolveCircleOBB(px, pz, r, b.x, b.z, b.w, b.d, -b.rotationY);
          if (Math.abs(res.x - px) > 0.01 || Math.abs(res.y - pz) > 0.01) {
            return true;
          }
        }

        const sList = this.segCells[cellIdx];
        for (let i = 0; i < sList.length; i++) {
          const idx = sList[i];
          if (this.segStamps[idx] === st) continue;
          this.segStamps[idx] = st;
          const entry = this.segEntries[idx];
          const seg = entry.col;
          if (seg.active === false) continue;
          if (px + r < entry.minX || px - r > entry.maxX || pz + r < entry.minZ || pz - r > entry.maxZ) {
            continue;
          }
          const res = resolveCircleSegment(px, pz, r, seg.x1, seg.z1, seg.x2, seg.z2, seg.halfThickness);
          if (Math.abs(res.x - px) > 0.01 || Math.abs(res.y - pz) > 0.01) {
            return true;
          }
        }

        const cList = this.circleCells[cellIdx];
        for (let i = 0; i < cList.length; i++) {
          const idx = cList[i];
          if (this.circleStamps[idx] === st) continue;
          this.circleStamps[idx] = st;
          const c = this.circleEntries[idx].col;
          const res = resolveCircleCircle(px, pz, r, c.x, c.z, c.radius);
          if (Math.abs(res.x - px) > 0.01 || Math.abs(res.y - pz) > 0.01) {
            return true;
          }
        }
      }
    }

    return false;
  }

  public hasLineOfSight2D(x1: number, z1: number, x2: number, z2: number): boolean {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minZ = Math.min(z1, z2);
    const maxZ = Math.max(z1, z2);

    const gx0 = Math.max(0, Math.min(this.cols - 1, Math.floor((minX - this.originX) * INV_CELL)));
    const gx1 = Math.max(0, Math.min(this.cols - 1, Math.floor((maxX - this.originX) * INV_CELL)));
    const gz0 = Math.max(0, Math.min(this.rows - 1, Math.floor((minZ - this.originZ) * INV_CELL)));
    const gz1 = Math.max(0, Math.min(this.rows - 1, Math.floor((maxZ - this.originZ) * INV_CELL)));

    const st = this.nextStamp();

    for (let gz = gz0; gz <= gz1; gz++) {
      const rowOff = gz * this.cols;
      for (let gx = gx0; gx <= gx1; gx++) {
        const cellIdx = rowOff + gx;

        const bList = this.boxCells[cellIdx];
        for (let i = 0; i < bList.length; i++) {
          const idx = bList[i];
          if (this.boxStamps[idx] === st) continue;
          this.boxStamps[idx] = st;
          const entry = this.boxEntries[idx];
          const b = entry.col;
          if (b.active === false) continue;
          if (maxX < entry.minX || minX > entry.maxX || maxZ < entry.minZ || minZ > entry.maxZ) {
            continue;
          }
          if (entry.isAligned) {
            if (segmentIntersectsAABB(x1, z1, x2, z2, entry.aabbX, entry.aabbZ, b.w, b.d)) {
              return false;
            }
          } else if (segmentIntersectsOBB(x1, z1, x2, z2, b.x, b.z, b.w, b.d, -b.rotationY)) {
            return false;
          }
        }

        const sList = this.segCells[cellIdx];
        for (let i = 0; i < sList.length; i++) {
          const idx = sList[i];
          if (this.segStamps[idx] === st) continue;
          this.segStamps[idx] = st;
          const entry = this.segEntries[idx];
          const seg = entry.col;
          if (seg.active === false) continue;
          if (maxX < entry.minX || minX > entry.maxX || maxZ < entry.minZ || minZ > entry.maxZ) {
            continue;
          }
          if (segmentsIntersect2D(x1, z1, x2, z2, seg.x1, seg.z1, seg.x2, seg.z2)) {
            return false;
          }
        }
      }
    }

    return true;
  }

  public queryRayCells(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    onBox: (b: BoxCollider) => void,
    onSeg: (s: SegmentCollider) => void,
    onCircle: (c: CircleCollider) => void
  ): void {
    const gx0 = Math.max(0, Math.min(this.cols - 1, Math.floor((minX - this.originX) * INV_CELL)));
    const gx1 = Math.max(0, Math.min(this.cols - 1, Math.floor((maxX - this.originX) * INV_CELL)));
    const gz0 = Math.max(0, Math.min(this.rows - 1, Math.floor((minZ - this.originZ) * INV_CELL)));
    const gz1 = Math.max(0, Math.min(this.rows - 1, Math.floor((maxZ - this.originZ) * INV_CELL)));

    const st = this.nextStamp();

    for (let gz = gz0; gz <= gz1; gz++) {
      const rowOff = gz * this.cols;
      for (let gx = gx0; gx <= gx1; gx++) {
        const cellIdx = rowOff + gx;

        const bList = this.boxCells[cellIdx];
        for (let i = 0; i < bList.length; i++) {
          const idx = bList[i];
          if (this.boxStamps[idx] === st) continue;
          this.boxStamps[idx] = st;
          const b = this.boxEntries[idx].col;
          if (b.active === false || b.ignoreCamera) continue;
          onBox(b);
        }

        const sList = this.segCells[cellIdx];
        for (let i = 0; i < sList.length; i++) {
          const idx = sList[i];
          if (this.segStamps[idx] === st) continue;
          this.segStamps[idx] = st;
          const s = this.segEntries[idx].col;
          if (s.active === false || s.ignoreCamera) continue;
          onSeg(s);
        }

        const cList = this.circleCells[cellIdx];
        for (let i = 0; i < cList.length; i++) {
          const idx = cList[i];
          if (this.circleStamps[idx] === st) continue;
          this.circleStamps[idx] = st;
          const c = this.circleEntries[idx].col;
          if (c.ignoreCamera) continue;
          onCircle(c);
        }
      }
    }
  }
}

const gridCache = new WeakMap<WorldColliders, ColliderSpatialGrid>();

export function getColliderGrid(colliders: WorldColliders): ColliderSpatialGrid {
  let grid = gridCache.get(colliders);
  if (!grid) {
    grid = new ColliderSpatialGrid(colliders);
    gridCache.set(colliders, grid);
  } else {
    grid.ensureUpToDate(colliders);
  }
  return grid;
}
