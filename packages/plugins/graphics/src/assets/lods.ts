import { isAssetDescriptor, type AssetId } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import type { ModelDescriptor } from './files';
import type { MeshDescriptor } from './mesh';

/** @internal Shared type keys keep validation independent of module initialization order. */
export const MESH_KEY = '@dark-star/graphics/mesh';
export const MODEL_KEY = '@dark-star/graphics/model';

/**
 * Distance or projected size at which a camera switches to a coarser model.
 * Each chain uses a single measurement, starting with the most detailed alternative.
 */
export type LodThreshold =
	| {
			/** Minimum camera distance in world units, in strictly increasing order. */
			readonly distance: number;
			readonly maxProjectedDiameter?: never;
	  }
	| {
			/** Maximum diameter in framebuffer pixels, in strictly decreasing order. */
			readonly maxProjectedDiameter: number;
			readonly distance?: never;
	  };

/**
 * An explicit alternative to a complete mesh or imported model.
 *
 * @typeParam T - A descriptor at declaration time or its world-local ID after loading.
 */
export type LodLevel<T = MeshDescriptor | ModelDescriptor> = LodThreshold & {
	/** Replacement drawn at the same entity transform as the base asset. */
	readonly model: T;
};

/**
 * A simplification target for one automatically generated level of detail.
 * The renderer may retain more triangles to preserve the shape and its seams.
 */
export type AutoLodLevel = LodThreshold & {
	/** Fraction of the original triangles to retain, strictly between zero and one. */
	readonly ratio: number;
};

const DEFAULT_LEVELS = [
	{ maxProjectedDiameter: 128, ratio: 0.5 },
	{ maxProjectedDiameter: 48, ratio: 0.2 },
	{ maxProjectedDiameter: 16, ratio: 0.05 }
] as const;

/** @internal Thresholds and dependencies stay in the same order through registration. */
export interface LodPlan {
	readonly settings: {
		readonly lods?: readonly LodThreshold[];
		readonly autoLods?: readonly AutoLodLevel[];
	};
	readonly models?: readonly (MeshDescriptor | ModelDescriptor)[];
}

/** Both kinds of level use the same ordering and a single unit per list. */
const thresholdsFor = (levels: readonly LodThreshold[]): LodThreshold[] => {
	assert(levels.length > 0, 'Expected at least one LOD level');

	const projected = levels[0].maxProjectedDiameter !== undefined;
	const thresholds: LodThreshold[] = [];
	let previous = projected ? Infinity : 0;

	for (const { distance, maxProjectedDiameter } of levels) {
		if (projected) {
			assert(
				distance === undefined &&
					typeof maxProjectedDiameter === 'number' &&
					maxProjectedDiameter > 0 &&
					maxProjectedDiameter < previous,
				'LOD pixel diameters must be positive and strictly decreasing'
			);

			thresholds.push(Object.freeze({ maxProjectedDiameter }));
			previous = maxProjectedDiameter;
		} else {
			assert(
				maxProjectedDiameter === undefined &&
					typeof distance === 'number' &&
					distance > previous &&
					Number.isFinite(distance * distance),
				'LOD distances must be positive and strictly increasing'
			);

			thresholds.push(Object.freeze({ distance }));
			previous = distance;
		}
	}

	return thresholds;
};

/** @internal Snapshot explicit thresholds while retaining each descriptor as a dependency. */
export const describeLods = (levels: readonly LodLevel[]): LodPlan => {
	const lods = Object.freeze(thresholdsFor(levels));
	const models = levels.map(({ model }) => {
		assert(
			isAssetDescriptor(model) && (model.type === MESH_KEY || model.type === MODEL_KEY),
			'Expected a mesh or model descriptor for each LOD level'
		);
		assert(
			!model.data.lods && !model.data.autoLods,
			'Declare all LOD levels on the base mesh or model'
		);

		return model;
	});

	return { settings: { lods }, models: Object.freeze(models) };
};

/** @internal Validate automatic targets before any geometry is generated or downloaded. */
export const describeAutoLods = (requested: readonly AutoLodLevel[]): LodPlan => {
	const levels = requested.length ? requested : DEFAULT_LEVELS;
	let previous = 1;
	const autoLods = thresholdsFor(levels).map((threshold, index) => {
		const { ratio } = levels[index];
		assert(
			typeof ratio === 'number' && ratio > 0 && ratio < previous,
			'LOD ratios must be between zero and one and strictly decreasing'
		);
		previous = ratio;

		return Object.freeze({ ...threshold, ratio });
	});

	return { settings: { autoLods: Object.freeze(autoLods) } };
};

/**
 * Pairs the declared thresholds with the manager-local IDs of the alternative models.
 * Custom model loaders can use this after the manager resolves the dependencies.
 *
 * @param thresholds - Thresholds stored in the mesh or file descriptor.
 * @param models - Loaded model IDs in the same order.
 * @returns The resolved levels, or undefined for a single-detail asset.
 */
export const resolveLods = (
	thresholds?: readonly LodThreshold[],
	models?: readonly AssetId[]
): readonly LodLevel<AssetId>[] | undefined => {
	assert(thresholds?.length === models?.length, 'Expected one model per LOD threshold');

	if (!thresholds || !models) {
		return;
	}

	return Object.freeze(
		thresholds.map((threshold, i) => Object.freeze({ ...threshold, model: models[i] }))
	);
};
