import { plugin } from '@dark-star/ecs';
import type { Plugin } from '@dark-star/ecs';

import { SpatialCategory } from '../spatial-category.component';
import { SpatialStatic } from '../spatial-static.component';

import { SpatialBounds3 } from './spatial-bounds3.component';
import { SpatialIndex3 } from './spatial-index3';
import type { SpatialIndexDescriptor3 } from './spatial-index3';
import type { SpatialStructureClass3 } from './spatial-structure3';

/**
 * Installs the default 3D spatial index and configures its implementation.
 *
 * @remarks Registers the bounds, category, and static components, and
 * the resource and maintenance systems belonging to {@link SpatialIndex3}.
 *
 * @typeParam TOptions - Configuration accepted by the structure.
 * @typeParam TChanges - Payload used by the structure's resource change hooks.
 * @param Structure - Constructor implementing the 3D spatial contract.
 * @param options - Configuration supplied to each structure instance.
 * @returns Plugin descriptor for the configured index.
 */
export function Spatial3<TOptions, TChanges>(
	Structure: SpatialStructureClass3<TOptions, TChanges>,
	options: NoInfer<TOptions>
): Plugin;
/** Installs a structure whose constructor accepts no configuration. */
export function Spatial3<TChanges>(
	Structure: SpatialStructureClass3<undefined, TChanges>,
	options?: undefined
): Plugin;
/**
 * Installs multiple independently configured 3D spatial indexes.
 *
 * @param indexes - Resource descriptors created with `spatialIndex3()`.
 * @returns Plugin descriptor registering their resources and maintenance systems.
 */
export function Spatial3(indexes: readonly SpatialIndexDescriptor3[]): Plugin;
export function Spatial3<TOptions, TChanges>(
	structureOrIndexes: SpatialStructureClass3<TOptions, TChanges> | readonly SpatialIndexDescriptor3[],
	options?: TOptions
): Plugin {
	return plugin((builder) => {
		builder.registerComponent(SpatialBounds3).registerComponent(SpatialCategory).registerComponent(SpatialStatic);

		let indexes: readonly SpatialIndexDescriptor3[];
		if (typeof structureOrIndexes === 'function') {
			builder.registerResource(SpatialIndex3, (moving, stationary) =>
				new structureOrIndexes({ moving, stationary }, options as TOptions)
			);
			indexes = [SpatialIndex3];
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
		name: '@dark-star/spatial/Spatial3',
		displayName: '3D Spatial Indexing',
		description: 'Registers 3D spatial components, indexes, and maintenance systems.'
	});
}
