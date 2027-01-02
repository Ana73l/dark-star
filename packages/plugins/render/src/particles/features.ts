import { ParticleBlend } from '@dark-star/graphics';

import { ViewUniformOffset, type ViewFrame } from '../graphics/frame';

import type { ParticlePage } from './page';

/** @internal Compile only the texture, geometry and environment paths used by a draw. */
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

/** @internal The camera may have no active fog or no directional shadow map this frame. */
export const cameraFeatures = (frame: ViewFrame): number => {
	const view = frame.view;
	const fog = view[ViewUniformOffset.AmbientGround + 3] || view[ViewUniformOffset.AmbientHorizon + 3];
	return (fog ? ParticleFeature.Fog : 0) | (frame.shadows?.active ? ParticleFeature.Shadow : 0);
};

/** @internal Share the same specialization rules between the two backends. */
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
