import { plugin } from '@dark-star/ecs';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { CameraPicking } from './camera';
import { CameraInput } from './camera-input.event';
import { controlCamera } from './camera.system';
import { CameraControls } from './camera-controls.component';
import { CreatureModels } from './creature-models.resource';
import { showImpacts, updateImpacts } from './effects.system';
import { ImpactEmitter } from './impact-emitter.resource';
import { Impact } from './impact.component';
import { PlacementCursor, PlacementGrid } from './placement.tag';
import { WaveLoad } from './wave-load.resource';

/** Registers the battlefield-specific camera controls, effects and overlay state. */
export const PresentationPlugin = plugin((builder) => {
	builder
		.registerComponent(BattlefieldMeshes, {})
		.registerComponent(Impact)
		.registerComponent(PlacementGrid)
		.registerComponent(PlacementCursor)
		.registerComponent(CameraControls)
		.registerResource(CameraPicking)
		.registerResource(CreatureModels)
		.registerResource(ImpactEmitter)
		.registerResource(WaveLoad)
		.registerEvent(CameraInput)
		.registerSystem(controlCamera)
		.registerSystem(updateImpacts)
		.registerSystem(showImpacts);
});
