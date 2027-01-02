/**
 * @packageDocumentation
 *
 * Shared rendering components and procedural assets for Dark Star.
 *
 * @remarks
 * Register {@link Graphics} on a world builder to make the rendering components
 * available to systems. Use {@link mesh} to compose geometry and materials.
 * The native renderer installs its own loaders. Use {@link registerGraphicsLoaders}
 * on a standalone asset manager to inspect CPU geometry and materials directly.
 */
export {
	ModelClipType,
	SpriteClipType,
	type ClipGroup,
	type ModelClipAsset,
	type ModelClipSource,
	type SpriteClipAsset,
	type SpriteClipOptions,
	type SpriteClipSource
} from './assets/clips';
export * from './assets/files';
export * from './assets/loaders';
export { resolveLods, type AutoLodLevel, type LodLevel, type LodThreshold } from './assets/lods';
export * from './assets/material';
export * from './assets/mesh';
export * from './assets/particles';
export {
	ParticleAlignment,
	ParticleBlend,
	ParticleShape,
	ParticleSort,
	ParticleSpace,
	particleBox,
	particleCone,
	particleDisk,
	particleSphere,
	type ParticleForces,
	type ParticleMotion,
	type ParticleOptions,
	type ParticleVolume,
	type RibbonOptions
} from './assets/particle-options';
export {
	colorRange,
	curve,
	gradient,
	MAX_PARTICLE_KEYS,
	overLifetime,
	range,
	type ParticleColorKey,
	type ParticleColorRange,
	type ParticleCurve,
	type ParticleGradient,
	type ParticleKey,
	type ParticleRange
} from './assets/particle-values';
export * from './assets/sky';
export * from './assets/sprite';

export * from './geometry/geometry';
export * from './geometry/geometry-loader';
export type { Matrix4, Transformable, TransformOptions, Vector3 } from './geometry/transform';

export * from './components/animation.components';
export * from './components/camera.components';
export * from './components/environment.components';
export * from './components/fog.components';
export * from './components/light.components';
export * from './components/render2.components';
export * from './components/render3.components';
export * from './components/shared.components';

export * from './graphics.plugin';
