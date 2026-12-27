import { Tick, phase } from '@dark-star/ecs';

/**
 * Groups the maintenance systems of all 2D and 3D indexes within {@link Tick}.
 *
 * @remarks
 * A sibling phase created with `phase(Tick).after(SpatialPhase)` can read
 * the indexes published this tick. Independent indexes can still rebuild
 * concurrently. To order work around just one index, use its `prepare`
 * and `rebuild` systems as explicit dependencies.
 */
export const SpatialPhase = phase(Tick)
	.meta({
		name: '@dark-star/spatial/SpatialPhase',
		displayName: 'Spatial Indexing',
		description: 'Collects spatial data, builds indexes and publishes them for queries.'
	});
