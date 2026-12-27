/**
 * @packageDocumentation
 *
 * Spatial indexing contracts, shared ECS components, and worker-capable
 * maintenance pipelines for 2D and 3D applications.
 */
export * from './spatial-category.component';
export * from './spatial-category';
export * from './spatial-static.component';
export * from './query-results';
export * from './index-sources/spatial-source';
export { withSpatialPages } from './index-sources/query-spatial-pages';
export * from './spatial-maintenance';
export * from './spatial-index';
export * from './spatial.phase';

export * from './spatial2/bounds2';
export * from './spatial2/ray2';
export * from './spatial2/spatial-source2';
export * from './spatial2/spatial-structure2';
export * from './spatial2/spatial-index2';
export * from './spatial2/spatial2.plugin';

export * from './spatial3/bounds3';
export * from './spatial3/frustum3';
export * from './spatial3/ray3';
export * from './spatial3/spatial-source3';
export * from './spatial3/spatial-structure3';
export * from './spatial3/spatial-index3';
export * from './spatial3/spatial3.plugin';

export * from './structures/packed-grid3/packed-grid3';
export {
	FrustumQueryBatch3,
	type FrustumPartition3,
	type FrustumView3
} from './structures/packed-grid3/frustum-query-batch3';
