import { plugin } from '@dark-star/ecs';

import { Animation, MorphWeights3, SkinPose3 } from './components/animation.components';
import {
	ActiveCamera,
	CameraViewport,
	FlyCamera3,
	FollowCamera3,
	OrbitCamera3,
	OrthographicCamera2,
	OrthographicCamera3,
	PerspectiveCamera3
} from './components/camera.components';
import { Environment3, EnvironmentVolume3, Skybox3 } from './components/environment.components';
import { Fog3, FogVolume3, HeightFog3 } from './components/fog.components';
import {
	AmbientHorizon3,
	AmbientLight3,
	DirectionalLight3,
	HemisphereLight3,
	Light3,
	LightShadow3,
	PointLight3,
	ShadowCaster3,
	ShadowReceiver3,
	SpotLight3
} from './components/light.components';
import { DrawOrder2, Sprite2, Text2, TileMap2 } from './components/render2.components';
import {
	Billboard3,
	MaterialOverride3,
	Mesh,
	TransformParent3
} from './components/render3.components';
import {
	DirectionalParticleBurst2,
	DirectionalParticleBurst3,
	Hidden,
	ParticleBurst2,
	ParticleBurst3,
	ParticleEmitter,
	RenderLayers,
	Tint
} from './components/shared.components';

/**
 * Registers the shared components for 2D and 3D rendering.
 *
 * @remarks
 * Systems and renderers can query the same cameras, meshes, lights, and environments.
 * For example, a weather system can update {@link Fog3} on an {@link Environment3}
 * entity. The renderer decides which effects to draw. Register the transform and
 * geometry components used by your application alongside this plugin.
 *
 * @example
 * ```ts
 * import { createWorld } from '@dark-star/ecs';
 * import { Graphics } from '@dark-star/graphics';
 *
 * const world = await createWorld()
 * 	.addPlugin(Graphics)
 * 	.build();
 * ```
 */
export const Graphics = plugin((builder) => {
	builder
		.registerComponent(Hidden)
		.registerComponent(RenderLayers)
		.registerComponent(Tint)
		.registerComponent(Animation)
		.registerComponent(ParticleEmitter)
		.registerEvent(ParticleBurst2)
		.registerEvent(ParticleBurst3)
		.registerEvent(DirectionalParticleBurst2)
		.registerEvent(DirectionalParticleBurst3)
		.registerComponent(Sprite2)
		.registerComponent(DrawOrder2)
		.registerComponent(ActiveCamera)
		.registerComponent(OrbitCamera3)
		.registerComponent(FollowCamera3)
		.registerComponent(FlyCamera3)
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
		.registerComponent(ShadowReceiver3)
		.registerComponent(LightShadow3)
		.registerComponent(CameraViewport)
		.registerComponent(Environment3)
		.registerComponent(EnvironmentVolume3)
		.registerComponent(Skybox3)
		.registerComponent(AmbientLight3)
		.registerComponent(HemisphereLight3)
		.registerComponent(AmbientHorizon3)
		.registerComponent(Fog3)
		.registerComponent(HeightFog3)
		.registerComponent(FogVolume3);
}).meta({
	displayName: 'Graphics',
	name: '@dark-star/graphics/Graphics',
	description: 'Registers shared 2D and 3D rendering components, including lights and environments.'
});
