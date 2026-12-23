/**
 * @packageDocumentation
 *
 * Shared rendering components and procedural assets for Dark Star.
 *
 * @remarks
 * Register {@link Graphics} on a world builder to make the rendering components
 * available to systems. Use {@link mesh} to compose geometry and materials, then
 * install {@link registerGraphicsLoaders} on the asset manager that loads them.
 * Asset creation is independent of the world's simulation and graphics backend.
 */
export * from './assets/files';
export * from './assets/loaders';
export * from './assets/material';
export * from './assets/mesh';

export * from './geometry/geometry';
export * from './geometry/geometry-loader';
export type { Matrix4, Transformable, TransformOptions, Vector3 } from './geometry/transform';

export * from './components/animation.components';
export * from './components/camera.components';
export * from './components/light.components';
export * from './components/render2.components';
export * from './components/render3.components';
export * from './components/shared.components';

export * from './graphics.plugin';
