import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { CameraInput } from './camera-input.event';
import { controlCamera } from './camera.system';
import { ActiveCamera } from './active-camera.tag';
import { Impact } from './impact.component';
import { Material } from './material.component';
import { Mesh, MeshAsset } from './mesh.component';
import { OrbitCamera } from './orbit-camera.component';
import { PerspectiveCamera } from './perspective-camera.component';
import { expireImpacts, showImpacts } from './effects.system';
import { RenderSurface } from './presentation';

export const RendererPlugin = (builder: WorldBuilder<WorldContext>): void => {
	builder.registerComponent(Mesh).registerComponent(Material).registerComponent(Impact)
		.registerComponent(ActiveCamera).registerComponent(OrbitCamera).registerComponent(PerspectiveCamera)
		.registerEvent(CameraInput).registerResource(RenderSurface)
		.registerSystem(controlCamera).registerSystem(expireImpacts).registerSystem(showImpacts);
};
