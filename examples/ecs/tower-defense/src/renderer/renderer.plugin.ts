import { World, archetype, read } from '@dark-star/ecs';
import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { MatchPhase, MatchState } from '../core/match-state.component';
import { CAMPAIGN_SECTOR } from '../terrain/campaign-terrain';
import { Position } from '../transforms/position.component';

import { Camera, INITIAL_ORBIT } from './camera';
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

const TerrainShape = archetype(Position, Mesh, Material);
const CameraShape = archetype(ActiveCamera, OrbitCamera, PerspectiveCamera);

export const RendererPlugin = (builder: WorldBuilder<WorldContext>): void => {
	builder.registerComponent(Mesh).registerComponent(Material).registerComponent(Impact)
		.registerComponent(ActiveCamera).registerComponent(OrbitCamera).registerComponent(PerspectiveCamera)
		.registerEvent(CameraInput).registerResource(RenderSurface)
		.registerSystem(controlCamera).registerSystem(expireImpacts).registerSystem(showImpacts)
		.onStartup([World, read(MatchState)], (world, match) => {
			world.registry.createEntity(TerrainShape, (position, mesh, material) => {
				position.x = position.y = position.z = 0;
				mesh.asset = MeshAsset.Terrain;
				material.red = material.green = material.blue = 1;
			});
			world.registry.createEntity(CameraShape, (orbit, perspective) => {
				Object.assign(orbit, INITIAL_ORBIT);
				perspective.fov = 2 * Math.PI / 7;
				new Camera(orbit).focusSector(CAMPAIGN_SECTOR, match.phase === MatchPhase.Stress);
			});
		});
};
