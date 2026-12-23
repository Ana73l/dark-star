/**
 * @packageDocumentation
 *
 * Asset descriptors, numeric IDs, loaders, and typed asset stores. Import the
 * ECS integration from `@dark-star/assets/ecs`.
 *
 * @module standalone
 */
export { assetType, isAssetDescriptor } from './asset-descriptor';
export type { AssetDependencies, AssetDescriptor, AssetType } from './asset-descriptor';
export type { AssetDescriptorLoader, AssetLoader } from './asset-loader';
export { AssetManager } from './asset-manager';
export type { AssetId, AssetIds, AssetPaths, AssetSelection } from './asset-paths';
export { AssetStatus } from './asset-state';
export type { AssetStore } from './asset-store';
