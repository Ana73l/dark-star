import { plugin } from '@dark-star/ecs';

import { AnimationPlayback, MorphWeights3, SkinPose3 } from './animation.components';
import {
	ActiveCamera,
	CameraViewport,
	OrthographicCamera2,
	OrthographicCamera3,
	PerspectiveCamera3
} from './camera.components';
import { DirectionalLight3, Light3, LightShadow3, PointLight3, ShadowCaster3, SpotLight3 } from './light.components';
import { DrawOrder2, Sprite2, Text2, TileMap2 } from './render2.components';
import { Billboard3, MaterialOverride3, Mesh, TransformParent3 } from './render3.components';
import { ParticleEmitter, RenderLayers, Tint } from './shared.components';

/**
 * Registers the shared components for 2D and 3D rendering.
 *
 * @remarks
 * Registers descriptors for cameras, visibility, animation, particles, sprites, text, tile
 * maps, meshes, models, lights, and shadows. Application systems and renderers can use the
 * same descriptors in queries. Renderers provide the asset registries and views that
 * interpret these components. Register the transform components used by your application
 * alongside this plugin.
 *
 * @example
 * ```ts
 * import { createWorld } from '@dark-star/ecs';
 * import { RenderComponents } from '@dark-star/render-components';
 *
 * const world = await createWorld()
 * 	.addPlugin(RenderComponents)
 * 	.build();
 * ```
 */
export const RenderComponents = plugin((builder) => {
	builder
		.registerComponent(RenderLayers)
		.registerComponent(Tint)
		.registerComponent(AnimationPlayback)
		.registerComponent(ParticleEmitter)
		.registerComponent(Sprite2)
		.registerComponent(DrawOrder2)
		.registerComponent(ActiveCamera)
		.registerComponent(OrthographicCamera2)
		.registerComponent(TileMap2)
		.registerComponent(Text2)
		.registerComponent(Mesh)
		.registerComponent(MaterialOverride3)
		.registerComponent(TransformParent3)
		.registerComponent(Billboard3)
		.registerComponent(SkinPose3)
		.registerComponent(MorphWeights3)
		.registerComponent(PerspectiveCamera3)
		.registerComponent(OrthographicCamera3)
		.registerComponent(Light3)
		.registerComponent(DirectionalLight3)
		.registerComponent(PointLight3)
		.registerComponent(SpotLight3)
		.registerComponent(ShadowCaster3)
		.registerComponent(LightShadow3)
		.registerComponent(CameraViewport);
}).meta({
	displayName: 'Render Components',
	name: '@dark-star/render-components/RenderComponents',
	description: 'Registers shared renderable, camera, light, animation, and particle components.'
});
