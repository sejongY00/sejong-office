import { Box3, Mesh, Object3D, Vector3 } from 'three';
import { toWidthDepthHeight } from './format';
import type { UpAxis } from './types';

export interface BuildPlatePreset {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
}

export type BuildPlateStatus = 'fits' | 'fits-rotated' | 'exceeds';

export interface BuildPlateFit extends BuildPlatePreset {
  status: BuildPlateStatus;
}

export interface ModelPrintReport {
  size: { x: number; y: number; z: number };
  meshCount: number;
  vertexCount: number;
  triangleCount: number;
  surfaceArea: number;
  volume: number;
  topologySkipped: boolean;
  openEdges: number;
  nonManifoldEdges: number;
  isManifold: boolean;
  isWatertight: boolean;
}

/** Topology checks are O(triangles) with large maps, so very dense models skip them. */
export const TOPOLOGY_TRIANGLE_LIMIT = 300_000;

export const BUILD_PLATES: readonly BuildPlatePreset[] = [
  { id: '180', label: '180×180×180', x: 180, y: 180, z: 180 },
  { id: '220', label: '220×220×250', x: 220, y: 220, z: 250 },
  { id: '256', label: '256×256×256', x: 256, y: 256, z: 256 },
  { id: '300', label: '300×300×300', x: 300, y: 300, z: 300 },
];

/**
 * Checks the model against each printer plate. Printers stand the part on Z,
 * so width, depth and height come from the viewer's up axis, not raw x/y/z.
 */
export function evaluateBuildPlates(
  size: { x: number; y: number; z: number },
  upAxis: UpAxis,
  plates: readonly BuildPlatePreset[] = BUILD_PLATES,
): BuildPlateFit[] {
  const { w, d, h } = toWidthDepthHeight(size, upAxis);
  return plates.map((plate) => {
    let status: BuildPlateStatus = 'exceeds';
    if (w <= plate.x && d <= plate.y && h <= plate.z) status = 'fits';
    else if (d <= plate.x && w <= plate.y && h <= plate.z) status = 'fits-rotated';
    return { ...plate, status };
  });
}

interface WorldMesh {
  positions: Float64Array;
  index: ArrayLike<number> | null;
  vertexCount: number;
  triangleCount: number;
}

function collectWorldMeshes(root: Object3D, bounds: Box3): WorldMesh[] {
  root.updateWorldMatrix(true, true);
  const result: WorldMesh[] = [];
  const point = new Vector3();
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const position = mesh.geometry.getAttribute('position');
    if (!position || position.count < 1) return;
    const positions = new Float64Array(position.count * 3);
    for (let i = 0; i < position.count; i += 1) {
      point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      positions[i * 3] = point.x;
      positions[i * 3 + 1] = point.y;
      positions[i * 3 + 2] = point.z;
      bounds.expandByPoint(point);
    }
    const index = mesh.geometry.getIndex()?.array ?? null;
    const triangleCount = Math.floor(
      (index ? index.length : position.count) / 3,
    );
    result.push({
      positions,
      index,
      vertexCount: position.count,
      triangleCount,
    });
  });
  return result;
}

function vertexAt(mesh: WorldMesh, triangle: number, corner: number) {
  const base = triangle * 3 + corner;
  return mesh.index ? mesh.index[base] : base;
}

/** Counts shared edges inside one mesh after welding vertices that sit on the same quantized spot. */
function countEdges(
  mesh: WorldMesh,
  step: number,
): { open: number; nonManifold: number } {
  const welded = new Map<string, number>();
  const weldedId = new Int32Array(mesh.vertexCount);
  for (let i = 0; i < mesh.vertexCount; i += 1) {
    const key = `${Math.round(mesh.positions[i * 3] / step)},${Math.round(
      mesh.positions[i * 3 + 1] / step,
    )},${Math.round(mesh.positions[i * 3 + 2] / step)}`;
    let id = welded.get(key);
    if (id === undefined) {
      id = welded.size;
      welded.set(key, id);
    }
    weldedId[i] = id;
  }

  const edges = new Map<number, number>();
  const stride = 2 ** 21;
  const bump = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? a * stride + b : b * stride + a;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  };
  for (let t = 0; t < mesh.triangleCount; t += 1) {
    const a = weldedId[vertexAt(mesh, t, 0)];
    const b = weldedId[vertexAt(mesh, t, 1)];
    const c = weldedId[vertexAt(mesh, t, 2)];
    bump(a, b);
    bump(b, c);
    bump(c, a);
  }

  let open = 0;
  let nonManifold = 0;
  for (const count of edges.values()) {
    if (count === 1) open += 1;
    else if (count >= 3) nonManifold += 1;
  }
  return { open, nonManifold };
}

export function analyzeModelForPrint(root: Object3D): ModelPrintReport {
  const bounds = new Box3();
  const meshes = collectWorldMeshes(root, bounds);

  let vertexCount = 0;
  let triangleCount = 0;
  for (const mesh of meshes) {
    vertexCount += mesh.vertexCount;
    triangleCount += mesh.triangleCount;
  }

  const size = bounds.isEmpty()
    ? { x: 0, y: 0, z: 0 }
    : {
        x: bounds.max.x - bounds.min.x,
        y: bounds.max.y - bounds.min.y,
        z: bounds.max.z - bounds.min.z,
      };

  let surfaceArea = 0;
  let volume = 0;
  for (const mesh of meshes) {
    const p = mesh.positions;
    let meshVolume = 0;
    for (let t = 0; t < mesh.triangleCount; t += 1) {
      const a = vertexAt(mesh, t, 0) * 3;
      const b = vertexAt(mesh, t, 1) * 3;
      const c = vertexAt(mesh, t, 2) * 3;
      const ax = p[a];
      const ay = p[a + 1];
      const az = p[a + 2];
      const bx = p[b];
      const by = p[b + 1];
      const bz = p[b + 2];
      const cx = p[c];
      const cy = p[c + 1];
      const cz = p[c + 2];
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      surfaceArea += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
      meshVolume +=
        (ax * (by * cz - bz * cy) -
          ay * (bx * cz - bz * cx) +
          az * (bx * cy - by * cx)) /
        6;
    }
    // Per mesh, so a mirrored copy (negative scale flips winding) adds instead of cancelling.
    volume += Math.abs(meshVolume);
  }

  const topologySkipped = triangleCount > TOPOLOGY_TRIANGLE_LIMIT;
  let openEdges = 0;
  let nonManifoldEdges = 0;
  if (!topologySkipped && triangleCount > 0) {
    const diagonal = Math.hypot(size.x, size.y, size.z);
    const step = Math.max(diagonal * 1e-6, 1e-9);
    for (const mesh of meshes) {
      const counts = countEdges(mesh, step);
      openEdges += counts.open;
      nonManifoldEdges += counts.nonManifold;
    }
  }

  const checked = !topologySkipped && triangleCount > 0;
  return {
    size,
    meshCount: meshes.length,
    vertexCount,
    triangleCount,
    surfaceArea,
    volume,
    topologySkipped,
    openEdges,
    nonManifoldEdges,
    isManifold: checked && nonManifoldEdges === 0,
    isWatertight: checked && openEdges === 0 && nonManifoldEdges === 0,
  };
}
