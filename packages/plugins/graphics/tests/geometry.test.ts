import { AssetManager, isAssetDescriptor } from '@dark-star/assets';
import { describe, expect, it } from 'vitest';

import {
	box,
	capsule,
	cone,
	cylinder,
	geometry,
	plane,
	quad,
	registerGeometryLoader,
	sphere,
	torus,
	type GeometryAsset,
	type GeometryDescriptor
} from '../src';

const resolve = async (shape: GeometryDescriptor): Promise<GeometryAsset> => {
	using assets = new AssetManager();
	const geometries = registerGeometryLoader(assets);
	const { id } = assets.register({ id: shape });

	await assets.load(id);

	return geometries.get(id)!;
};

const checkSurface = ({ positions, normals, uvs, indices, bounds }: GeometryAsset): void => {
	const count = positions.length / 3;

	expect(normals).toHaveLength(count * 3);
	expect(uvs).toHaveLength(count * 2);
	expect(indices).toBeInstanceOf(Uint16Array);
	expect(uvs!.every((v) => v >= 0 && v <= 1)).toBe(true);

	for (let i = 0; i < positions.length; i += 3) {
		expect(Math.hypot(normals![i], normals![i + 1], normals![i + 2])).toBeCloseTo(1, 5);

		for (let axis = 0; axis < 3; axis++) {
			expect(positions[i + axis]).toBeGreaterThanOrEqual(bounds.min[axis]);
			expect(positions[i + axis]).toBeLessThanOrEqual(bounds.max[axis]);
		}
	}

	// The face cross product must point along the supplied outward normals.
	// Zero-area triangles, including at the poles of a sphere, fail this check.
	for (let i = 0; i < indices!.length; i += 3) {
		const a = indices![i] * 3;
		const b = indices![i + 1] * 3;
		const c = indices![i + 2] * 3;

		const x = positions[b] - positions[a];
		const y = positions[b + 1] - positions[a + 1];
		const z = positions[b + 2] - positions[a + 2];

		const u = positions[c] - positions[a];
		const v = positions[c + 1] - positions[a + 1];
		const w = positions[c + 2] - positions[a + 2];

		const dot =
			(y * w - z * v) * normals![a] +
			(z * u - x * w) * normals![a + 1] +
			(x * v - y * u) * normals![a + 2];

		expect(dot).toBeGreaterThan(0);
	}
};

describe('procedural geometry', () => {
	it.each([
		{
			name: 'box',
			shape: box({ width: 2, height: 4, depth: 6 }),
			triangles: 12,
			max: [1, 2, 3]
		},
		{ name: 'plane', shape: plane({ depth: 4 }), triangles: 2, max: [0.5, 0, 2] },
		{ name: 'quad', shape: quad({ height: 4 }), triangles: 2, max: [0.5, 2, 0] },
		{
			name: 'sphere',
			shape: sphere({ segments: 8, rings: 4 }),
			triangles: 48,
			max: [0.5, 0.5, 0.5]
		},
		{
			name: 'cylinder',
			shape: cylinder({ segments: 8, height: 4 }),
			triangles: 32,
			max: [0.5, 2, 0.5]
		},
		{ name: 'cone', shape: cone({ segments: 8, radius: 2 }), triangles: 16, max: [2, 0.5, 2] },
		{
			name: 'capsule',
			shape: capsule({ segments: 8, rings: 2 }),
			triangles: 64,
			max: [0.5, 1, 0.5]
		},
		{
			name: 'torus',
			shape: torus({ segments: 8, tubeSegments: 4 }),
			triangles: 64,
			max: [0.625, 0.125, 0.625]
		}
	])('generates a correctly wound $name with local bounds', async ({ shape, max, triangles }) => {
		expect(isAssetDescriptor(shape)).toBe(true);
		expect(Object.isFrozen(shape)).toBe(true);

		const result = await resolve(shape);

		expect(result.indices).toHaveLength(triangles * 3);
		expect(result.bounds.max).toEqual(max);
		expect(result.bounds.min).toEqual(max.map((n) => (n === 0 ? 0 : -n)));
		checkSurface(result);
	});

	it('duplicates circular seams for UVs while closing positions and normals', async () => {
		const { positions, normals, uvs } = await resolve(sphere({ segments: 7, rings: 3 }));

		for (let row = 0; row <= 3; row++) {
			const first = row * 8;
			const last = first + 7;

			for (const values of [positions, normals!]) {
				expect(values.slice(first * 3, first * 3 + 3)).toEqual(
					values.slice(last * 3, last * 3 + 3)
				);
			}

			expect(uvs![first * 2]).toBe(0);
			expect(uvs![last * 2]).toBe(1);
		}
	});

	it('uses 16-bit indices up to 65,536 vertices and promotes larger meshes', async () => {
		const small = await resolve(torus({ segments: 255, tubeSegments: 255 }));

		expect(small.indices).toBeInstanceOf(Uint16Array);
		expect(small.indices!.at(-1)).toBe(65535);

		const large = await resolve(torus({ segments: 256, tubeSegments: 255 }));

		expect(large.indices).toBeInstanceOf(Uint32Array);
		expect(large.indices!.at(-1)).toBe(large.positions.length / 3 - 1);
	});

	it('validates dimensions and subdivision counts before allocating buffers', async () => {
		expect(() => box({ width: NaN })).toThrow();
		expect(() => cylinder({ height: -1 })).toThrow();
		expect(() => sphere({ radius: Infinity })).toThrow();
		expect(() => capsule({ segments: 2 })).toThrow();
		expect(() => sphere({ rings: 1.5 })).toThrow();
		expect(() => torus({ radius: 1, tubeRadius: 1 })).toThrow();
		expect(() => quad({ rotation: [0, 0, 0, 0] })).toThrow();
		expect(() => plane().scale(1, 0, 1)).toThrow();

		await expect(resolve(sphere({ segments: Number.MAX_SAFE_INTEGER }))).rejects.toThrow(
			'Too many'
		);
	});
});

describe('custom geometry and placement', () => {
	const positions = Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0);

	it('borrows custom arrays and derives bounds on load', async () => {
		const colors = new Float32Array(12);
		const uvs2 = new Float32Array(6);
		const triangle = geometry({ positions, colors, uvs2 });

		const data = await resolve(triangle);

		expect(data.positions).toBe(positions);
		expect(data.colors).toBe(colors);
		expect(data.uvs2).toBe(uvs2);
		expect(data.indices).toBeUndefined();
		expect(data.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] });
	});

	it('chooses the index width when reversing non-indexed triangles across the 16-bit boundary', async () => {
		const lastUint16 = 2 ** 16 - 1;

		// The nearest complete triangle lists contain 65,535 and 65,538 vertices.
		for (const vertices of [lastUint16, lastUint16 + 3]) {
			const source = geometry({ positions: new Float32Array(vertices * 3) });
			const { indices } = await resolve(source.scale(-1, 1, 1));

			expect(indices).toBeInstanceOf(vertices === lastUint16 ? Uint16Array : Uint32Array);
			expect(indices!.at(-2)).toBe(vertices - 1);
		}
	});

	it('rejects malformed attribute streams, positions and triangle lists during loading', async () => {
		for (const invalid of [
			{ positions: new Float32Array() },
			{ positions: new Float32Array(6) },
			{ positions: new Float32Array(9).fill(Infinity) },
			{ positions, uvs: new Float32Array(5) },
			{ positions, normals: new Float32Array(9).fill(NaN) },
			{ positions, indices: Uint16Array.of(0, 1) },
			{ positions, indices: Uint32Array.of(0, 1, 3) }
		]) {
			await expect(resolve(geometry(invalid))).rejects.toThrow();
		}
	});

	it('applies operations in call order and preserves the reusable source', async () => {
		const source = box({ width: 2, height: 4 });
		const moved = source
			.rotateZ(Math.PI / 2)
			.scale(2)
			.translate(4, 0, 0);

		const data = await resolve(moved);

		expect(data.bounds.max).toEqual([8, 2, 1]);
		expect(data.bounds.min[0]).toBeCloseTo(0);
		expect((await resolve(source)).bounds.max).toEqual([1, 2, 0.5]);

		checkSurface(data);
	});

	it('transforms normals by inverse transpose and corrects reflected winding and tangent signs', async () => {
		const normals = Float32Array.of(1, 1, 0, 1, 1, 0, 1, 1, 0);
		const tangents = Float32Array.of(0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1);
		const source = geometry({ positions, normals, tangents });

		const mirrored = await resolve(source.scale(-2, 1, 1));

		expect(mirrored.indices).toEqual(Uint16Array.of(0, 2, 1));
		expect(mirrored.normals![0]).toBeCloseTo(-1 / Math.sqrt(5));
		expect(mirrored.normals![1]).toBeCloseTo(2 / Math.sqrt(5));
		expect(mirrored.tangents![3]).toBe(-1);
		expect(tangents[3]).toBe(1);
		expect(normals[0]).toBe(1);

		checkSurface(await resolve(cone({ segments: 6 }).scale(-1, 2, 3)));
	});
});
