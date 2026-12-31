import { plugin } from '@dark-star/ecs';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { CameraPicking } from './camera';
import { CameraInput } from './camera-input.event';
import { controlCamera } from './camera.system';
import { CreatureModels } from './creature-models.resource';
import { WaveLoad } from './wave-load.resource';
import { expireImpacts, showImpacts } from './effects.system';
import { Impact } from './impact.component';
import { CameraControls } from './camera-controls.component';
import { PlacementCursor, PlacementGrid } from './placement.tag';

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
		.registerResource(WaveLoad)
		.registerEvent(CameraInput)
		.registerSystem(controlCamera)
		.registerSystem(expireImpacts)
		.registerSystem(showImpacts);
});
