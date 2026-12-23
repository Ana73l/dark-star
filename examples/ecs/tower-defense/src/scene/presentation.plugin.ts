import { plugin } from '@dark-star/ecs';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { CameraInput } from './camera-input.event';
import { controlCamera } from './camera.system';
import { expireImpacts, showImpacts } from './effects.system';
import { Impact } from './impact.component';
import { CameraControls } from './camera-controls.component';
import { PlacementCursor, PlacementGrid } from './overlay.system';

/** Registers the battlefield-specific camera controls, effects and overlay state. */
export const PresentationPlugin = plugin((builder) => {
	builder
		.registerComponent(BattlefieldMeshes, {})
		.registerComponent(Impact)
		.registerComponent(PlacementGrid)
		.registerComponent(PlacementCursor)
		.registerComponent(CameraControls)
		.registerEvent(CameraInput)
		.registerSystem(controlCamera)
		.registerSystem(expireImpacts)
		.registerSystem(showImpacts);
});
