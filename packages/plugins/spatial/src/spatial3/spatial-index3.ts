import { assert } from '@dark-star/ecs';

import { SpatialIndexDescriptor } from '../spatial-index';
import type { SpatialSource } from '../index-sources/spatial-source';

import type { Bounds3Columns } from './bounds3';
import { DefaultSpatialSource3 } from './spatial-source3';
import type { SpatialRuntime3, SpatialStructureClass3 } from './spatial-structure3';

/**
 * Resource descriptor for a 3D index and its maintenance systems.
 */
export type SpatialIndexDescriptor3 = SpatialIndexDescriptor<Bounds3Columns, SpatialRuntime3>;

/**
 * Default 3D spatial resource configured by `Spatial3(Structure, options)`.
 *
 * @remarks Import this descriptor wherever systems access the default index.
 * Its world-local implementation is selected by the plugin during registration.
 * Use `SpatialIndex3.rebuild` to order queries after publication.
 */
export const SpatialIndex3: SpatialIndexDescriptor3 = new SpatialIndexDescriptor(
	DefaultSpatialSource3,
	() => {
		assert(false, 'Configure SpatialIndex3 with the Spatial3 plugin');
	}
);

/**
 * Declares an independently configured 3D spatial index.
 *
 * @remarks Define the descriptor in a shared module, then pass it to the
 * `Spatial3` plugin along with any other indexes the world requires. The
 * plugin registers the resource and its maintenance systems. Every world and
 * participating worker constructs its own structure instance.
 *
 * @typeParam TOptions - Configuration accepted by the structure.
 * @typeParam TChanges - Payload used by the structure's resource change hooks.
 * @param Structure - Constructor implementing the 3D spatial contract.
 * @param options - Configuration supplied to each structure instance.
 * @param source - Worker-resolvable parameters selecting the indexed rows.
 * @returns A resource descriptor for the configured index.
 */
export function spatialIndex3<TOptions, TChanges>(
	Structure: SpatialStructureClass3<TOptions, TChanges>,
	options: NoInfer<TOptions>,
	source?: SpatialSource<Bounds3Columns>
): SpatialIndexDescriptor3;
/** Declares an index whose constructor accepts no configuration. */
export function spatialIndex3<TChanges>(
	Structure: SpatialStructureClass3<undefined, TChanges>,
	options?: undefined,
	source?: SpatialSource<Bounds3Columns>
): SpatialIndexDescriptor3;
export function spatialIndex3<TOptions, TChanges>(
	Structure: SpatialStructureClass3<TOptions, TChanges>,
	options?: TOptions,
	source: SpatialSource<Bounds3Columns> = DefaultSpatialSource3
): SpatialIndexDescriptor3 {
	return new SpatialIndexDescriptor(source, (moving, stationary) => new Structure({ moving, stationary }, options as TOptions));
}
