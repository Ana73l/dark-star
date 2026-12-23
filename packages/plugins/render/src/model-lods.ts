import type { AssetManager } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import type { ModelAsset } from './model';
import type { ModelLod } from './render-options';

export interface LodConfig {
	readonly projected: boolean;
	/** Explicit alternatives have asset IDs. Generated models belong to their base asset. */
	readonly levels: readonly { asset: number | ModelAsset; threshold: number }[];
}

/** World-local asset IDs and the thresholds used to select them. */
export type ModelLods = Pick<ReadonlyMap<number, LodConfig>, 'get'>;

/** Registers LOD URLs with the same asset manager consumers use for their models. */
export const registerModelLods = (
	assets: AssetManager,
	configs: readonly ModelLod[]
): ModelLods => {
	const lods = new Map<number, LodConfig>();

	for (const config of configs) {
		const { base } = assets.register({ base: config.model });
		assert(!lods.has(base), 'Model already has an LOD configuration');
		const levels: { asset: number; threshold: number }[] = [];
		const projected = config.levels[0]?.maxProjectedDiameter !== undefined;
		let previous = projected ? Infinity : 0;

		for (const level of config.levels) {
			const threshold = projected
				? (level.maxProjectedDiameter ?? NaN)
				: (level.distance ?? NaN) ** 2;
			assert(
				Number.isFinite(threshold) &&
					threshold > 0 &&
					(projected
						? level.distance === undefined && threshold < previous
						: level.maxProjectedDiameter === undefined &&
							(level.distance ?? 0) > 0 &&
							threshold > previous),
				'Model LOD levels must use increasing positive distances or decreasing positive pixel diameters'
			);
			const { asset } = assets.register({ asset: level.model });
			levels.push({ asset, threshold });
			previous = threshold;
		}

		lods.set(base, { projected, levels });
	}

	return lods;
};
