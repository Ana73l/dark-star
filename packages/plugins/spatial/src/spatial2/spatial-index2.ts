import { assert } from '@dark-star/ecs';

import { SpatialIndexDescriptor } from '../spatial-index';
import type { SpatialSource } from '../index-sources/spatial-source';

import type { Bounds2Columns } from './bounds2';
import { DefaultSpatialSource2 } from './spatial-source2';
import type { SpatialRuntime2, SpatialStructureClass2 } from './spatial-structure2';

/**
 * Resource descriptor for a 2D index and its maintenance systems.
 */
export type SpatialIndexDescriptor2 = SpatialIndexDescriptor<Bounds2Columns, SpatialRuntime2>;

/**
 * Default 2D spatial resource configured by `Spatial2(Structure, options)`.
 *
 * @remarks Import this descriptor wherever systems access the default index.
 * Its world-local implementation is selected by the plugin during registration.
 * Use `SpatialIndex2.rebuild` to order queries after publication.
 */
export const SpatialIndex2: SpatialIndexDescriptor2 = new SpatialIndexDescriptor(
	DefaultSpatialSource2,
	() => {
		assert(false, 'Configure SpatialIndex2 with the Spatial2 plugin');
	}
);

/**
 * Declares an independently configured 2D spatial index.
 *
 * @remarks Define the descriptor in a shared module, then pass it to the
 * `Spatial2` plugin along with any other indexes the world requires. The
 * plugin registers the resource and its maintenance systems. Every world and
 * participating worker constructs its own structure instance.
 *
 * @typeParam TOptions - Configuration accepted by the structure.
 * @typeParam TChanges - Payload used by the structure's resource change hooks.
 * @param Structure - Constructor implementing the 2D spatial contract.
 * @param options - Configuration supplied to each structure instance.
 * @param source - Worker-resolvable parameters selecting the indexed rows.
 * @returns A resource descriptor for the configured index.
 */
export function spatialIndex2<TOptions, TChanges>(
	Structure: SpatialStructureClass2<TOptions, TChanges>,
	options: NoInfer<TOptions>,
	source?: SpatialSource<Bounds2Columns>
): SpatialIndexDescriptor2;
/** Declares an index whose constructor accepts no configuration. */
export function spatialIndex2<TChanges>(
	Structure: SpatialStructureClass2<undefined, TChanges>,
	options?: undefined,
	source?: SpatialSource<Bounds2Columns>
): SpatialIndexDescriptor2;
export function spatialIndex2<TOptions, TChanges>(
	Structure: SpatialStructureClass2<TOptions, TChanges>,
	options?: TOptions,
	source: SpatialSource<Bounds2Columns> = DefaultSpatialSource2
): SpatialIndexDescriptor2 {
	return new SpatialIndexDescriptor(source, (moving, stationary) => new Structure({ moving, stationary }, options as TOptions));
}
