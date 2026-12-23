import { assert } from '@dark-star/ecs';

/**
 * Three coordinates or scale factors in X, Y, Z order.
 * The containing field determines whether the values represent distances or ratios.
 */
export type Vector3 = readonly [number, number, number];

/**
 * A column-major affine transform acting on column vectors.
 *
 * @remarks
 * The first three columns describe the transformed basis vectors. Elements
 * 12, 13 and 14 hold translation. A mesh part's matrix takes positions from
 * the source geometry into the mesh's local coordinate space.
 */
export type Matrix4 = readonly [
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number
];

/**
 * Initial placement of a primitive relative to the mesh origin.
 *
 * @remarks
 * The factory scales the shape along its local axes, rotates it around the
 * origin and applies the translation last. Omitted values leave the corresponding
 * part of the transform unchanged.
 */
export interface TransformOptions {
	/**
	 * XYZ offset applied after scale and rotation, in mesh units.
	 *
	 * @defaultValue `[0, 0, 0]`
	 */
	readonly position?: Vector3;

	/**
	 * Rotation quaternion in X, Y, Z, W order, matching the Rotation3 component.
	 * The quaternion must have finite, nonzero length and is normalized during placement.
	 *
	 * @defaultValue `[0, 0, 0, 1]`
	 */
	readonly rotation?: readonly [number, number, number, number];

	/**
	 * A uniform factor or separate factors along X, Y and Z. Each factor must be
	 * finite and nonzero. A negative factor mirrors the corresponding axis.
	 *
	 * @defaultValue `1`
	 */
	readonly scale?: number | Vector3;
}

/**
 * Placement operations shared by geometry and finished meshes.
 *
 * @remarks
 * Calls apply in order. Translating before a rotation also rotates the offset.
 * To rotate a part around its own origin and then place it, rotate first.
 * Each call returns a new descriptor, keeping the original available for reuse.
 *
 * @typeParam T - Descriptor returned after applying an operation.
 *
 * @example
 * ```ts
 * import { cylinder } from '@dark-star/graphics';
 *
 * const axle = cylinder({ height: 2, radius: 0.1 })
 * 	.rotateZ(Math.PI / 2)
 * 	.translate(0, 0.5, 0);
 * ```
 */
export interface Transformable<T> {
	/**
	 * Moves the current placement along the mesh axes.
	 *
	 * @param x - Signed offset along X.
	 * @param y - Signed offset along Y.
	 * @param z - Signed offset along Z.
	 * @returns A new descriptor with the offset applied after its existing transform.
	 */
	translate(x: number, y: number, z: number): T;

	/**
	 * Rotates the current placement around the X axis through the origin.
	 *
	 * @param radians - Right-handed angle in radians.
	 * @returns A new descriptor with the rotation applied after its existing transform.
	 */
	rotateX(radians: number): T;

	/**
	 * Rotates the current placement around the Y axis through the origin.
	 *
	 * @param radians - Right-handed angle in radians.
	 * @returns A new descriptor with the rotation applied after its existing transform.
	 */
	rotateY(radians: number): T;

	/**
	 * Rotates the current placement around the Z axis through the origin.
	 *
	 * @param radians - Right-handed angle in radians.
	 * @returns A new descriptor with the rotation applied after its existing transform.
	 */
	rotateZ(radians: number): T;

	/**
	 * Scales all coordinates, including previous translations, about the origin.
	 *
	 * @param uniform - Finite, nonzero factor for all three axes.
	 * @returns A uniformly scaled descriptor.
	 */
	scale(uniform: number): T;

	/**
	 * Scales each axis independently. A negative factor mirrors the corresponding axis.
	 *
	 * @param x - Nonzero scale along X.
	 * @param y - Nonzero scale along Y.
	 * @param z - Nonzero scale along Z.
	 * @returns A new descriptor with the scale applied after its existing transform.
	 */
	scale(x: number, y: number, z: number): T;
}

/**
 * @internal
 *
 * Shared placement of an untransformed shape. Its identity also lets composition
 * skip multiplication when the existing transform leaves the shape unchanged.
 */
export const IDENTITY_MATRIX: Matrix4 = Object.freeze([
	1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1
]);

/**
 * @internal
 *
 * Checks the composed coefficients before sharing a matrix between descriptors.
 *
 * @param values - Sixteen coefficients in column-major order.
 * @returns The frozen matrix.
 * @throws If any coefficient is nonfinite.
 */
const matrix = (values: Matrix4): Matrix4 => {
	assert(values.every(Number.isFinite), 'Transform values must be finite');

	return Object.freeze(values);
};

/**
 * @internal
 *
 * Converts primitive options to a column-major matrix.
 *
 * @remarks
 * Scaling the quaternion products by two over the squared length accounts
 * for non-unit inputs. Scaling each basis column applies local scale before rotation.
 *
 * @param options - Initial scale, XYZW rotation and translation.
 * @returns The combined matrix, or the shared identity when all options are absent.
 * @throws If a scale factor is zero, the quaternion is invalid or a coefficient is nonfinite.
 */
export const placement = ({ position, rotation, scale }: TransformOptions): Matrix4 => {
	if (position === undefined && rotation === undefined && scale === undefined) {
		return IDENTITY_MATRIX;
	}

	const [px, py, pz] = position ?? [0, 0, 0];
	const [sx, sy, sz] = typeof scale === 'number' ? [scale, scale, scale] : (scale ?? [1, 1, 1]);

	assert(sx !== 0 && sy !== 0 && sz !== 0, 'Scale must be non-zero on each axis');

	const [x, y, z, w] = rotation ?? [0, 0, 0, 1];
	const lengthSquared = x * x + y * y + z * z + w * w;

	assert(Number.isFinite(lengthSquared) && lengthSquared > 0, 'Invalid rotation quaternion');

	const k = 2 / lengthSquared;

	return matrix([
		(1 - k * (y * y + z * z)) * sx,
		k * (x * y + z * w) * sx,
		k * (x * z - y * w) * sx,
		0,

		k * (x * y - z * w) * sy,
		(1 - k * (x * x + z * z)) * sy,
		k * (y * z + x * w) * sy,
		0,

		k * (x * z + y * w) * sz,
		k * (y * z - x * w) * sz,
		(1 - k * (x * x + y * y)) * sz,
		0,

		px,
		py,
		pz,
		1
	]);
};

/**
 * @internal
 *
 * Composes two placements without decomposing them into scale and rotation.
 * Keeping the full matrix preserves shear created by nonuniform scaling.
 *
 * @param a - Operation to apply last.
 * @param b - Existing placement applied first.
 * @returns The product `a * b` in column-major order.
 */
export const multiply = (a: Matrix4, b: Matrix4): Matrix4 => {
	if (b === IDENTITY_MATRIX) {
		return a;
	}

	const result: [...Matrix4] = [...IDENTITY_MATRIX];

	for (let column = 0; column < b.length; column += 4) {
		const x = b[column];
		const y = b[column + 1];
		const z = b[column + 2];

		for (let row = 0; row < 4; row++) {
			result[column + row] =
				a[row] * x + a[row + 4] * y + a[row + 8] * z + a[row + 12] * b[column + 3];
		}
	}

	return matrix(result);
};

/**
 * @internal
 *
 * Shares the fluent transform methods across descriptors. Each instance only
 * needs a callback that knows how to place its geometry or mesh.
 *
 * @typeParam T - Descriptor produced by the placement callback.
 */
class Placement<T> implements Transformable<T> {
	/**
	 * @private
	 *
	 * Composes a new operation with the transform already held by the descriptor.
	 */
	readonly #apply: (matrix: Matrix4) => T;

	/**
	 * Binds the placement operations to one immutable descriptor.
	 *
	 * @param apply - Factory that produces a descriptor for each added transform.
	 */
	public constructor(apply: (matrix: Matrix4) => T) {
		this.#apply = apply;
	}

	/**
	 * Adds a translation to the descriptor's placement.
	 *
	 * @param x - Offset along X.
	 * @param y - Offset along Y.
	 * @param z - Offset along Z.
	 * @returns The translated descriptor.
	 */
	public translate(x: number, y: number, z: number): T {
		return this.#apply(placement({ position: [x, y, z] }));
	}

	/**
	 * Expands the uniform overload into three factors before composing the scale.
	 *
	 * @param x - Uniform factor or scale along X.
	 * @param y - Scale along Y, defaulting to X.
	 * @param z - Scale along Z, defaulting to X.
	 * @returns The scaled descriptor.
	 */
	public scale(x: number, y = x, z = x): T {
		return this.#apply(placement({ scale: [x, y, z] }));
	}

	/**
	 * Composes a rotation around X using the corresponding quaternion half-angle.
	 *
	 * @param angle - Rotation in radians.
	 * @returns A descriptor with the additional X rotation.
	 */
	public rotateX(angle: number): T {
		return this.#apply(
			placement({ rotation: [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)] })
		);
	}

	/**
	 * Composes a rotation around Y using the corresponding quaternion half-angle.
	 *
	 * @param angle - Rotation in radians.
	 * @returns A descriptor with the additional Y rotation.
	 */
	public rotateY(angle: number): T {
		return this.#apply(
			placement({ rotation: [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)] })
		);
	}

	/**
	 * Composes a rotation around Z using the corresponding quaternion half-angle.
	 *
	 * @param angle - Rotation in radians.
	 * @returns A descriptor with the additional Z rotation.
	 */
	public rotateZ(angle: number): T {
		return this.#apply(
			placement({ rotation: [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)] })
		);
	}
}

/**
 * @internal
 *
 * Adds placement methods while preserving the descriptor's own properties.
 *
 * @remarks
 * The asset manager recognizes a non-enumerable symbol on the descriptor.
 * Copying complete property descriptors retains this symbol and its attributes.
 *
 * @typeParam T - Original asset descriptor.
 * @typeParam R - Result of applying a transform.
 * @param asset - Immutable descriptor supplied by an asset type factory.
 * @param apply - Callback that composes the requested operation.
 * @returns A frozen descriptor with the original data and shared placement methods.
 */
export const transformable = <T extends object, R>(
	asset: T,
	apply: (matrix: Matrix4) => R
): T & Transformable<R> => {
	const placed = Object.defineProperties(
		new Placement(apply),
		Object.getOwnPropertyDescriptors(asset)
	);

	return Object.freeze(placed) as T & Transformable<R>;
};
