import { ParticleBlend } from '@dark-star/graphics';

import { ViewUniformOffset, type ViewFrame } from '../graphics/frame';

import type { ParticlePage } from './page';

/**
 * @internal
 *
 * Bit flags that select the vertex layout, blend state and shader code for a particle draw.
 */
export const ParticleFeature = {
	Flat: 1,
	Mesh: 2,
	Texture: 4,
	Additive: 8,
	Gradient: 16,
	Oriented: 32,
	Soft: 64,
	Fog: 128,
	Shadow: 256,
	Ordered: 512,
	Ribbon: 1024
} as const;

export type ParticleFeature = (typeof ParticleFeature)[keyof typeof ParticleFeature];

/**
 * @internal
 *
 * Identifies the environment effects that the current view can supply to particle layers.
 */
export const cameraFeatures = (frame: ViewFrame): number => {
	const view = frame.view;
	const fog =
		view[ViewUniformOffset.AmbientGround + 3] || view[ViewUniformOffset.AmbientHorizon + 3];

	return (fog ? ParticleFeature.Fog : 0) | (frame.shadows?.active ? ParticleFeature.Shadow : 0);
};

/**
 * @internal
 *
 * Builds the common shader key for a single surface.
 *
 * @remarks
 * Fog and shadows require both a layer opt-in and an active camera feature. Only spatial
 * layers can request depth fading against opaque geometry.
 */
export const particleFeatures = (
	page: ParticlePage,
	camera: number,
	mesh: boolean,
	texture: boolean
): number => {
	const { layer, oriented } = page.program;

	return (
		(page.flat ? ParticleFeature.Flat : 0) |
		(layer.minDistance ? ParticleFeature.Ribbon : 0) |
		(mesh ? ParticleFeature.Mesh : 0) |
		(texture ? ParticleFeature.Texture : 0) |
		(layer.blend === ParticleBlend.Additive ? ParticleFeature.Additive : 0) |
		(layer.gradient ? ParticleFeature.Gradient : 0) |
		(oriented ? ParticleFeature.Oriented : 0) |
		(!page.flat && layer.softDistance ? ParticleFeature.Soft : 0) |
		(layer.fog ? camera & ParticleFeature.Fog : 0) |
		(layer.receiveShadows ? camera & ParticleFeature.Shadow : 0)
	);
};
