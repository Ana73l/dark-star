import type { AssetManager, AssetStore } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import {
	generate,
	NORMAL_SIZE,
	POSITION_SIZE,
	TRIANGLE_SIZE,
	UINT16_VERTEX_CAPACITY,
	UV_SIZE
} from './generate';
import { GeometryKind, GeometryType, type GeometryAsset, type GeometryData } from './geometry';
import type { Matrix4, Vector3 } from './transform';

/** @internal Optional attribute widths in floats per vertex. Tangents include a handedness sign. */
const ATTRIBUTE_SIZES = {
	normals: NORMAL_SIZE,
	tangents: 4,
	uvs: UV_SIZE,
	uvs2: UV_SIZE,
	colors: 4
};
const ATTRIBUTE_KEYS = Object.keys(ATTRIBUTE_SIZES) as (keyof typeof ATTRIBUTE_SIZES)[];

/**
 * @internal
 *
 * Checks that every supplied attribute describes the same number of vertices
 * and that each triangle refers to valid positions. Position values are checked
 * during bounds calculation to avoid scanning them twice.
 *
 * @param data - Borrowed buffers supplied by the geometry author.
 * @throws If a buffer has the wrong type, length, attribute values or indices.
 */
const validate = (data: GeometryData): void => {
	const { positions, indices } = data;

	assert(
		positions instanceof Float32Array &&
			positions.length > 0 &&
			positions.length % POSITION_SIZE === 0,
		'Expected nonempty XYZ positions'
	);

	const count = positions.length / POSITION_SIZE;

	for (const key of ATTRIBUTE_KEYS) {
		const array = data[key];

		if (array !== undefined) {
			assert(
				array instanceof Float32Array && array.length === count * ATTRIBUTE_SIZES[key],
				'Invalid geometry attribute length: ' + key
			);

			for (let i = 0; i < array.length; i++) {
				assert(Number.isFinite(array[i]), 'Expected finite geometry attributes');
			}
		}
	}

	if (indices === undefined) {
		assert(
			count % TRIANGLE_SIZE === 0,
			'Non-indexed geometry needs three vertices per triangle'
		);

		return;
	}

	assert(
		indices instanceof Uint16Array || indices instanceof Uint32Array,
		'Expected unsigned 16- or 32-bit indices'
	);
	assert(
		indices.length > 0 && indices.length % TRIANGLE_SIZE === 0,
		'Expected three indices per triangle'
	);

	for (let i = 0; i < indices.length; i++) {
		assert(indices[i] < count, 'Geometry index exceeds vertex count');
	}
};

/**
 * @internal
 *
 * Computes local bounds from the stored float32 coordinates so rounding from
 * generation or transformation cannot put vertices outside the measured box.
 *
 * @param data - Complete vertex data in the requested coordinate space.
 * @returns A frozen geometry that retains the supplied buffers and their bounds.
 * @throws If any position is nonfinite.
 */
const measure = (data: GeometryData): GeometryAsset => {
	const { positions } = data;
	const min: [...Vector3] = [Infinity, Infinity, Infinity];
	const max: [...Vector3] = [-Infinity, -Infinity, -Infinity];

	for (let i = 0; i < positions.length; i += POSITION_SIZE) {
		for (let axis = 0; axis < POSITION_SIZE; axis++) {
			const value = positions[i + axis];

			min[axis] = Math.min(value, min[axis]);
			max[axis] = Math.max(value, max[axis]);
		}
	}

	assert(min.every(Number.isFinite) && max.every(Number.isFinite), 'Expected finite positions');

	const bounds = Object.freeze({ min: Object.freeze(min), max: Object.freeze(max) });

	return Object.freeze({ ...data, bounds });
};

/**
 * @internal
 *
 * Swaps the final two indices of each triangle to preserve front faces after a
 * reflection. For unindexed geometry, builds a new index buffer so that all
 * vertex attributes can remain in their original order.
 *
 * @param data - Geometry before the reflection.
 * @returns A separate index buffer with reversed winding.
 */
const reversed = (data: GeometryData): Uint16Array | Uint32Array => {
	const count = data.positions.length / POSITION_SIZE;
	const indices =
		data.indices?.slice() ??
		(count <= UINT16_VERTEX_CAPACITY ? new Uint16Array(count) : new Uint32Array(count));

	for (let i = 0; i < indices.length; i += TRIANGLE_SIZE) {
		indices[i] = data.indices?.[i] ?? i;
		indices[i + 1] = data.indices?.[i + 2] ?? i + 2;
		indices[i + 2] = data.indices?.[i + 1] ?? i + 1;
	}

	return indices;
};

/**
 * @internal
 *
 * Applies placement to a standalone geometry without modifying its source.
 *
 * @remarks
 * Normals use the inverse transpose to remain perpendicular under nonuniform
 * scale. A reflection also reverses triangle winding and tangent handedness.
 * Attributes unaffected by the transform keep their original buffers.
 *
 * @param data - Loaded source geometry shared by all placements.
 * @param m - Combined affine transformation in column-major order.
 * @returns Geometry with transformed positions and any affected attributes.
 * @throws If the linear part of the transform is singular.
 */
const bake = (data: GeometryData, m: Matrix4): GeometryData => {
	const [a, b, c, , d, e, f, , g, h, i] = m;

	// Cofactor columns give the inverse transpose after correcting the sign and normalizing.
	const xx = e * i - f * h;
	const xy = f * g - d * i;
	const xz = d * h - e * g;

	const yx = h * c - i * b;
	const yy = i * a - g * c;
	const yz = g * b - h * a;

	const zx = b * f - c * e;
	const zy = c * d - a * f;
	const zz = a * e - b * d;

	const sign = Math.sign(a * xx + b * xy + c * xz);

	assert(sign === 1 || sign === -1, 'Expected an invertible transform');

	const source = data.positions;
	const positions = new Float32Array(source.length);

	for (let j = 0; j < source.length; j += POSITION_SIZE) {
		const x = source[j];
		const y = source[j + 1];
		const z = source[j + 2];

		positions[j] = a * x + d * y + g * z + m[12];
		positions[j + 1] = b * x + e * y + h * z + m[13];
		positions[j + 2] = c * x + f * y + i * z + m[14];
	}

	const result = { ...data, positions };

	if (data.normals) {
		const normals = data.normals.slice();

		result.normals = normals;

		for (let j = 0; j < normals.length; j += NORMAL_SIZE) {
			const x = normals[j];
			const y = normals[j + 1];
			const z = normals[j + 2];

			const nx = xx * x + yx * y + zx * z;
			const ny = xy * x + yy * y + zy * z;
			const nz = xz * x + yz * y + zz * z;
			const scale = sign / (Math.hypot(nx, ny, nz) || 1);

			normals[j] = nx * scale;
			normals[j + 1] = ny * scale;
			normals[j + 2] = nz * scale;
		}
	}

	if (data.tangents) {
		const tangents = data.tangents.slice();

		result.tangents = tangents;

		for (let j = 0; j < tangents.length; j += ATTRIBUTE_SIZES.tangents) {
			const x = tangents[j];
			const y = tangents[j + 1];
			const z = tangents[j + 2];

			const tx = a * x + d * y + g * z;
			const ty = b * x + e * y + h * z;
			const tz = c * x + f * y + i * z;
			const scale = 1 / (Math.hypot(tx, ty, tz) || 1);

			tangents[j] = tx * scale;
			tangents[j + 1] = ty * scale;
			tangents[j + 2] = tz * scale;
			tangents[j + 3] *= sign;
		}
	}

	if (sign < 0) {
		result.indices = reversed(data);
	}

	return result;
};

/**
 * Installs the CPU loader for primitive shapes and custom triangle data.
 *
 * @remarks
 * Use this loader on its own when only vertex data is needed.
 * {@link registerGraphicsLoaders} already includes it alongside the material
 * and mesh loaders. Register each loader once per asset manager.
 *
 * A standalone transformed shape loads its source first, then applies the
 * transform to separate buffers. Mesh parts can share the original geometry
 * because they retain their own matrices.
 *
 * @param assets - Manager that will own the geometry IDs and loaded values.
 * @returns A typed store for looking up loaded geometry and local bounds.
 * @throws If the manager is disposed or a geometry loader is already registered.
 *
 * @example
 * ```ts
 * import { AssetManager } from '@dark-star/assets';
 * import { box, registerGeometryLoader } from '@dark-star/graphics';
 *
 * const assets = new AssetManager();
 * const geometries = registerGeometryLoader(assets);
 * const { crate } = await assets.preload({ crate: box({ height: 2 }) });
 * const bounds = geometries.get(crate)?.bounds;
 *
 * assets.dispose();
 * ```
 */
export const registerGeometryLoader = (assets: AssetManager): AssetStore<GeometryAsset> => {
	const store: AssetStore<GeometryAsset> = assets.addLoader(GeometryType, {
		load: (recipe, { source }) => {
			if (recipe.kind === GeometryKind.Transform) {
				const base = source === undefined ? undefined : store.get(source);

				assert(base, 'Missing geometry source');

				return measure(bake(base, recipe.matrix));
			}

			if (recipe.kind === GeometryKind.Custom) {
				validate(recipe.vertices);
			}

			return measure(generate(recipe));
		}
	});

	return store;
};
