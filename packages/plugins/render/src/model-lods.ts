import type { AssetManager } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';

import type { ModelLod } from './render-options';

/** World-local asset IDs and squared camera distances for a model's alternatives. */
export type ModelLods = ReadonlyMap<number, readonly { asset: number; distanceSquared: number }[]>;

/** Registers LOD URLs with the same asset manager consumers use for their models. */
export const registerModelLods = (
	assets: AssetManager,
	configs: readonly ModelLod[]
): ModelLods => {
	const lods = new Map<number, { asset: number; distanceSquared: number }[]>();

	for (const config of configs) {
		const { base } = assets.register({ base: config.model });
		assert(!lods.has(base), 'Model already has an LOD configuration');
		const levels: { asset: number; distanceSquared: number }[] = [];
		let previous = 0;

		for (const level of config.levels) {
			const distanceSquared = level.distance ** 2;
			assert(
				Number.isFinite(distanceSquared) && level.distance > previous,
				'Model LOD distances must be finite, positive, and increasing'
			);
			const { asset } = assets.register({ asset: level.model });
			levels.push({ asset, distanceSquared });
			previous = level.distance;
		}

		lods.set(base, levels);
	}

	return lods;
};
