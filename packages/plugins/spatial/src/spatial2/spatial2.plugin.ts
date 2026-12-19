import { plugin } from '@dark-star/ecs';
import type { Plugin } from '@dark-star/ecs';

import { SpatialCategory } from '../spatial-category.component';
import { SpatialStatic } from '../spatial-static.component';

import { SpatialBounds2 } from './spatial-bounds2.component';
import { SpatialIndex2 } from './spatial-index2';
import type { SpatialIndexDescriptor2 } from './spatial-index2';
import type { SpatialStructureClass2 } from './spatial-structure2';

/**
 * Installs the default 2D spatial index and configures its implementation.
 *
 * @remarks Registers the bounds, category, and static components, and
 * the resource and maintenance systems belonging to {@link SpatialIndex2}.
 *
 * @typeParam TOptions - Configuration accepted by the structure.
 * @typeParam TChanges - Payload used by the structure's resource change hooks.
 * @param Structure - Constructor implementing the 2D spatial contract.
 * @param options - Configuration supplied to each structure instance.
 * @returns Plugin descriptor for the configured index.
 */
export function Spatial2<TOptions, TChanges>(
	Structure: SpatialStructureClass2<TOptions, TChanges>,
	options: NoInfer<TOptions>
): Plugin;
/** Installs a structure whose constructor accepts no configuration. */
export function Spatial2<TChanges>(
	Structure: SpatialStructureClass2<undefined, TChanges>,
	options?: undefined
): Plugin;
/**
 * Installs multiple independently configured 2D spatial indexes.
 *
 * @param indexes - Resource descriptors created with `spatialIndex2()`.
 * @returns Plugin descriptor registering their resources and maintenance systems.
 */
export function Spatial2(indexes: readonly SpatialIndexDescriptor2[]): Plugin;
export function Spatial2<TOptions, TChanges>(
	structureOrIndexes: SpatialStructureClass2<TOptions, TChanges> | readonly SpatialIndexDescriptor2[],
	options?: TOptions
): Plugin {
	return plugin((builder) => {
		builder.registerComponent(SpatialBounds2).registerComponent(SpatialCategory).registerComponent(SpatialStatic);

		let indexes: readonly SpatialIndexDescriptor2[];
		if (typeof structureOrIndexes === 'function') {
			builder.registerResource(SpatialIndex2, (moving, stationary) =>
				new structureOrIndexes({ moving, stationary }, options as TOptions)
			);
			indexes = [SpatialIndex2];
		} else {
			indexes = structureOrIndexes;
		}

		for (const index of indexes) {
			builder.registerResource(index);
			for (const system of index.systems) {
				builder.registerSystem(system);
			}
		}
	}).meta({
		name: '@dark-star/spatial/Spatial2',
		displayName: '2D Spatial Indexing',
		description: 'Registers 2D spatial components, indexes, and maintenance systems.'
	});
}
