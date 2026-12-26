import { describe, expect, it } from 'vitest';

import { normalizedPositions } from '../src/loaders/simplification/quadrics';
import { Simplifier } from '../src/loaders/simplification/simplifier';
import { positionRemap, Topology } from '../src/loaders/simplification/topology';
import { compactGeometry, UNUSED_VERTEX } from '../src/loaders/vertex-cache';
import { VERTEX_FLOATS } from '../src/model';

const pack = (...positions: number[][]): Float32Array => {
	const rows = new Float32Array(positions.length * VERTEX_FLOATS);
	for (const [i, position] of positions.entries()) {
		rows.set(position, i * VERTEX_FLOATS);
	}

	return rows;
};

const topology = (vertices: Float32Array, triangles: number[], open = false) => {
	const indices = Uint32Array.from(triangles);
	return new Topology(
		positionRemap(vertices),
		indices,
		normalizedPositions(vertices, indices),
		null,
		open
	);
};

describe('mesh reduction', () => {
	it('groups exact positions across UVs, signed zero and nonzero byte offsets', () => {
		const rows = pack([10], [0, -0, 3], [-0, 0, 3, 1], [1e-9, 0, 3], [0, 0, 3]);
		expect([...positionRemap(rows.subarray(VERTEX_FLOATS))]).toEqual([0, 0, 2, 0]);
	});

	it('ignores unused rows when calculating the relative error scale', () => {
		const rows = pack([100, 0, 0], [101, 0, 0], [100, 0.5, 0], [1000000, 0, 0]);
		const positions = normalizedPositions(rows, Uint32Array.of(0, 1, 2));
		expect([...positions.subarray(0, 9)]).toEqual([0, 0, 0, 1, 0, 0, 0, 0.5, 0]);
	});

	it('protects the tip of a thin spike even when its face planes are nearly parallel', () => {
		const rows = pack([0, 1, 0], [0, 0, 0], [0.001, 0, 0], [0, 0, 0.001]);
		const mesh = topology(rows, [0, 1, 2, 0, 2, 3, 0, 3, 1]);
		expect(mesh.locked[0]).toBe(0);
		expect(mesh.permits(0, 1, 0.01)).toBe(false);
	});

	it('rejects a tetrahedron collapse that would leave two overlapping faces', () => {
		const rows = pack([0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]);
		const mesh = topology(rows, [0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2]);
		expect([...mesh.locked]).toEqual([0, 0, 0, 0]);
		expect(mesh.permits(0, 1, Infinity)).toBe(false);
	});

	it('locks non-manifold edges and inconsistent winding', () => {
		const rows = pack([0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0, -1, 0]);
		for (const faces of [
			[0, 1, 2, 0, 1, 3],
			[0, 1, 2, 1, 0, 3, 0, 1, 4]
		]) {
			for (const open of [false, true]) {
				const mesh = topology(rows, faces, open);
				expect(mesh.locked[0]).toBe(1);
				expect(mesh.locked[1]).toBe(1);
			}
		}
	});

	it('only shortens an open fan along the outline, in either winding', () => {
		const rows = pack([0, 0], [0.5, 0], [1, 0], [1, 1], [0, 1]);
		const faces = [0, 1, 4, 1, 3, 4, 1, 2, 3];
		expect(topology(rows, faces).locked[1]).toBe(1);

		for (const indices of [faces, faces.slice().reverse()]) {
			const mesh = topology(rows, indices, true);
			expect(mesh.permits(1, 0, 0)).toBe(true);
			expect(mesh.permits(1, 2, 0)).toBe(true);
			expect(mesh.permits(1, 4, Infinity)).toBe(false);
			expect(mesh.permits(0, 1, Infinity)).toBe(false);
		}
	});

	it('protects narrow strips against a large local loss of area', () => {
		const rows = pack([0, 0], [0.5, -0.01], [1, 0], [1, 0.01], [0, 0.01]);
		const mesh = topology(rows, [0, 1, 4, 1, 3, 4, 1, 2, 3], true);
		expect(mesh.permits(1, 0, 1)).toBe(false);
		expect(mesh.permits(1, 2, 1)).toBe(false);
	});

	it('locks split boundary rows and disconnected fans at a shared point', () => {
		const rows = pack([0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [0, 0, 0, 1]);
		const split = topology(rows, [0, 1, 2, 5, 2, 3], true);
		expect(split.locked[0]).toBe(1);
		const touching = topology(rows, [0, 1, 2, 0, 3, 4], true);
		expect(touching.locked[0]).toBe(1);
		expect(touching.locked[1]).toBe(0);
	});

	it('keeps the previous level intact while reducing the next level', () => {
		const rows = pack(
			[0, 0, 0],
			[1, 0, 0],
			[1, 1, 0],
			[0, 1, 0],
			[0.25, 0.5, 0],
			[0.75, 0.5, 0]
		);
		const indices = Uint32Array.of(0, 1, 4, 1, 5, 4, 1, 2, 5, 2, 3, 5, 3, 4, 5, 3, 0, 4);
		const reducer = new Simplifier(rows, indices, positionRemap(rows), null, {
			values: rows,
			stride: VERTEX_FLOATS,
			appearance: VERTEX_FLOATS,
			weights: []
		});
		const settings = { error: 0.1, permissive: false, appearanceWeight: 1 };

		const first = reducer.reduce({ ...settings, target: 12 })!;
		const snapshot = first.slice();
		const last = reducer.reduce({ ...settings, target: 6 })!;
		expect(first).toHaveLength(12);
		expect(first).toEqual(snapshot);
		expect(last).toHaveLength(6);
		expect(new Set(last)).toEqual(new Set([0, 1, 2, 3]));
		expect(reducer.reduce({ ...settings, target: 3 })).toBeUndefined();
	});

	it('keeps the surface closed and consistently wound across successive collapses', () => {
		const rows = pack([0, 0, 1], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0, 0, -1]);
		const indices = Uint32Array.of(
			0,
			1,
			2,
			0,
			2,
			3,
			0,
			3,
			4,
			0,
			4,
			1,
			5,
			2,
			1,
			5,
			3,
			2,
			5,
			4,
			3,
			5,
			1,
			4
		);
		const reducer = new Simplifier(rows, indices, positionRemap(rows), null, {
			values: rows,
			stride: VERTEX_FLOATS,
			appearance: VERTEX_FLOATS,
			weights: []
		});

		for (const target of [18, 12]) {
			const triangles = reducer.reduce({
				target,
				error: 1,
				permissive: false,
				appearanceWeight: 1
			})!;
			expect(triangles).toHaveLength(target);
			const edges = new Set<string>();
			for (let i = 0; i < target; i++) {
				const a = triangles[i];
				const b = triangles[i % 3 === 2 ? i - 2 : i + 1];
				expect(a).not.toBe(b);
				edges.add(`${a},${b}`);
			}

			expect(edges.size).toBe(target);
			for (const edge of edges) {
				expect(edges.has(edge.split(',').reverse().join(','))).toBe(true);
			}
		}
	});
});

describe('vertex compaction', () => {
	it('remaps sparse rows in first-use order without changing their attributes', () => {
		const vertices = pack([1], [2], [3], [4]);
		const result = compactGeometry(vertices, Uint32Array.of(3, 0, 2, 2, 0, 3));
		expect([...result.remap]).toEqual([1, UNUSED_VERTEX, 2, 0]);
		expect([...result.indices!]).toEqual([0, 1, 2, 2, 1, 0]);
		expect(new Float32Array(result.vertices.buffer)).toEqual(pack([4], [1], [3]));
	});

	it.each([65536, 65537])('chooses the smallest safe index width for %i vertices', (count) => {
		const vertices = new Float32Array(count * VERTEX_FLOATS);
		const order = Uint32Array.from({ length: count }, (_, i) => count - i - 1);
		const result = compactGeometry(vertices, order);
		expect(result.indices).toBeInstanceOf(count === 65536 ? Uint16Array : Uint32Array);
		expect(result.indices!.at(-1)).toBe(count - 1);
	});
});
