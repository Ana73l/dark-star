import { prefab } from '@dark-star/ecs';
import { ActiveCamera, CameraUp, OrbitCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { CameraControls } from '../scene/camera-controls.component';

/** The game controls the orbit. The renderer derives the camera's position and orientation. */
export const CameraPrefab = prefab()
	.with(ActiveCamera)
	.with(CameraControls)
	.with(OrbitCamera3, { upAxis: CameraUp.Y })
	.with(PerspectiveCamera3, { near: 1, far: 16_000, fovY: (2 * Math.PI) / 7 })
	.with(Position3)
	.with(Rotation3, { w: 1 });

export const cameraFields = [CameraControls, OrbitCamera3] as const;
