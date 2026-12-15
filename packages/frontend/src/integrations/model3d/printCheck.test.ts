import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
} from 'three';
import {
  analyzeModelForPrint,
  evaluateBuildPlates,
  TOPOLOGY_TRIANGLE_LIMIT,
} from './printCheck';

function boxMesh(w: number, h: number, d: number) {
  return new Mesh(new BoxGeometry(w, h, d), new MeshBasicMaterial());
}

/** BoxGeometry without its +Z face (the fifth face, indices 24..29). */
function openBoxMesh() {
  const box = new BoxGeometry(2, 2, 2);
  const index = Array.from(box.getIndex()!.array);
  index.splice(24, 6);
  box.setIndex(index);
  return new Mesh(box, new MeshBasicMaterial());
}

describe('analyzeModelForPrint', () => {
  it('measures a closed 2x2x2 cube as watertight', () => {
    const report = analyzeModelForPrint(boxMesh(2, 2, 2));
    expect(report.size.x).toBeCloseTo(2);
    expect(report.size.y).toBeCloseTo(2);
    expect(report.size.z).toBeCloseTo(2);
    expect(report.meshCount).toBe(1);
    expect(report.triangleCount).toBe(12);
    expect(report.vertexCount).toBe(24);
    expect(report.volume).toBeCloseTo(8);
    expect(report.surfaceArea).toBeCloseTo(24);
    expect(report.topologySkipped).toBe(false);
    expect(report.openEdges).toBe(0);
    expect(report.nonManifoldEdges).toBe(0);
    expect(report.isManifold).toBe(true);
    expect(report.isWatertight).toBe(true);
  });

  it('does not cancel the volume of a mirrored copy', () => {
    const group = new Group();
    const original = boxMesh(2, 2, 2);
    const mirrored = boxMesh(2, 2, 2);
    mirrored.scale.set(-1, 1, 1);
    mirrored.position.set(5, 0, 0);
    group.add(original, mirrored);
    const report = analyzeModelForPrint(group);
    expect(report.meshCount).toBe(2);
    expect(report.volume).toBeCloseTo(16);
  });

  it('applies the world matrix to size, area and volume', () => {
    const group = new Group();
    const mesh = boxMesh(2, 2, 2);
    mesh.scale.set(2, 1, 1);
    mesh.position.set(10, 0, 0);
    group.add(mesh);
    const report = analyzeModelForPrint(group);
    expect(report.size.x).toBeCloseTo(4);
    expect(report.volume).toBeCloseTo(16);
    expect(report.surfaceArea).toBeCloseTo(2 * (4 * 2 + 4 * 2 + 2 * 2));
  });

  it('reports open edges when one face is missing', () => {
    const report = analyzeModelForPrint(openBoxMesh());
    expect(report.openEdges).toBe(4);
    expect(report.nonManifoldEdges).toBe(0);
    expect(report.isManifold).toBe(true);
    expect(report.isWatertight).toBe(false);
  });

  it('reports non-manifold edges when three faces share an edge', () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      'position',
      new Float32BufferAttribute(
        [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1],
        3,
      ),
    );
    geometry.setIndex([0, 1, 2, 0, 1, 3, 0, 1, 4]);
    const report = analyzeModelForPrint(new Mesh(geometry));
    expect(report.nonManifoldEdges).toBe(1);
    expect(report.isManifold).toBe(false);
    expect(report.isWatertight).toBe(false);
  });

  it('skips topology checks for very dense models', () => {
    const triangles = TOPOLOGY_TRIANGLE_LIMIT + 1;
    const positions = new Float32Array(triangles * 9);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    const report = analyzeModelForPrint(new Mesh(geometry));
    expect(report.triangleCount).toBe(triangles);
    expect(report.topologySkipped).toBe(true);
    expect(report.openEdges).toBe(0);
  });

  it('returns an empty report without meshes', () => {
    const report = analyzeModelForPrint(new Group());
    expect(report.meshCount).toBe(0);
    expect(report.size).toEqual({ x: 0, y: 0, z: 0 });
    expect(report.isWatertight).toBe(false);
    expect(report.isManifold).toBe(false);
  });
});

describe('evaluateBuildPlates', () => {
  const statuses = (size: { x: number; y: number; z: number }, up: 'y' | 'z') =>
    evaluateBuildPlates(size, up).map((plate) => plate.status);

  it('marks plates that fit and plates that are exceeded', () => {
    expect(statuses({ x: 200, y: 200, z: 200 }, 'z')).toEqual([
      'exceeds',
      'fits',
      'fits',
      'fits',
    ]);
  });

  it('reads the height from the up axis', () => {
    const size = { x: 100, y: 240, z: 100 };
    // Y-up: 240 is the height and the 220x220x250 plate is tall enough.
    expect(statuses(size, 'y')).toEqual(['exceeds', 'fits', 'fits', 'fits']);
    // Z-up: 240 is the depth, too deep for the 220 plate.
    expect(statuses(size, 'z')).toEqual(['exceeds', 'exceeds', 'fits', 'fits']);
  });

  it('accepts a part that only fits after a quarter turn', () => {
    const plates = [{ id: 'long', label: '300×100×100', x: 300, y: 100, z: 100 }];
    const [fit] = evaluateBuildPlates({ x: 100, y: 300, z: 50 }, 'z', plates);
    expect(fit.status).toBe('fits-rotated');
    const [tooBig] = evaluateBuildPlates({ x: 301, y: 301, z: 50 }, 'z', plates);
    expect(tooBig.status).toBe('exceeds');
  });
});
