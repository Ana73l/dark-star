import { ResourceDescriptor, system, write } from '@dark-star/ecs';
import type { MainParameter, System } from '@dark-star/ecs';

import type { SpatialMaintenance } from './spatial-maintenance';
import { withSpatialPages } from './index-sources/query-spatial-pages';
import type { SpatialBatches, SpatialSource } from './index-sources/spatial-source';

/** Number of workers available for distributing spatial maintenance jobs. */
const spatialWorkers: MainParameter<number> = {
	mainThreadOnly: true,
	conflictsWith: () => false,
	resolve: (world) => Math.max(1, world.threads.ecsCount)
};

/**
 * Resource descriptor and maintenance systems for one spatial index.
 *
 * @remarks
 * The descriptor can be passed directly to ECS system parameters with
 * `read()` or `write()`. Source reads participate in scheduling conflicts
 * so a structure can safely use the ECS columns during maintenance and
 * queries. Order bounds writers before {@link SpatialIndexDescriptor.prepare}
 * and query consumers after {@link SpatialIndexDescriptor.rebuild} when they
 * need the bounds published during the current tick.
 *
 * @typeParam TBounds - Layout of the bounds columns supplied by the source.
 * @typeParam TStructure - Public instance interface of the index.
 */
export class SpatialIndexDescriptor<
	TBounds,
	TStructure extends SpatialMaintenance
> extends ResourceDescriptor<TStructure, SpatialSource<TBounds>, false> {
	/** First maintenance system, which prepares the collection work on main. */
	public readonly prepare: System;
	/** Last maintenance system, which publishes the rebuilt index on main. */
	public readonly rebuild: System;
	/** All maintenance systems in their dependency order. */
	public readonly systems: readonly System[];

	/**
	 * Defines one worker-capable index with its own maintenance pipeline.
	 *
	 * @param source - Parameters selecting the moving and stationary rows.
	 * @param create - Constructor callback receiving the resolved source views.
	 */
	constructor(
		source: SpatialSource<TBounds>,
		create: (moving: SpatialBatches<TBounds>, stationary: SpatialBatches<TBounds>) => TStructure
	) {
		super([withSpatialPages(source[0]), withSpatialPages(source[1])], create, {
			mainThreadOnly: false,
			conflictsWith: (other) =>
				source[0].conflictsWith(other) || source[1].conflictsWith(other)
		});

		const writeIndex = write<ResourceDescriptor<TStructure, SpatialSource<TBounds>, false>>(this);
		const collectPartitions = this.partition((spatial) => spatial.collectPartitions);
		const buildPartitions = this.partition((spatial) => spatial.buildPartitions);

		/** Prepares the active collection partitions and their shared storage. */
		const prepare = system([writeIndex, spatialWorkers], (spatial, workers) =>
			spatial.prepare(workers)
		)
			.forceOnMainThread()
			.meta({
				name: '@dark-star/spatial/prepare',
				displayName: 'Prepare Spatial Index',
				description: 'Prepares the active spatial collection partitions.'
			});

		/** Collects indexed rows using the structure's active partition layout. */
		const collect = system([write(collectPartitions)], (partition) => partition.collect())
			.parallel()
			.after(prepare)
			.meta({
				name: '@dark-star/spatial/collect',
				displayName: 'Collect Spatial Bounds',
				description: 'Collects spatial bounds in independent resource partitions.'
			});

		/** Consolidates collected entries and prepares the build partitions. */
		const merge = system([writeIndex], (spatial) => spatial.merge())
			.forceOnMainThread()
			.after(collect)
			.meta({
				name: '@dark-star/spatial/merge',
				displayName: 'Merge Spatial Bounds',
				description: 'Consolidates collected bounds and prepares spatial build work.'
			});

		/** Builds the spatial structure over independent partitions. */
		const build = system([write(buildPartitions)], (partition) => partition.build())
			.parallel()
			.after(merge)
			.meta({
				name: '@dark-star/spatial/build',
				displayName: 'Build Spatial Index',
				description: 'Builds the active spatial index partitions.'
			});

		/** Publishes the completed index and its revision to query consumers. */
		const rebuild = system([writeIndex], (spatial) => spatial.finish())
			.forceOnMainThread()
			.after(build)
			.meta({
				name: '@dark-star/spatial/rebuild',
				displayName: 'Publish Spatial Index',
				description: 'Publishes the completed spatial index for queries.'
			});

		this.prepare = prepare;
		this.rebuild = rebuild;
		this.systems = [prepare, collect, merge, build, rebuild];
	}
}
