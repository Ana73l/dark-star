import { World, query, read, system, write } from '@dark-star/ecs';
import { ActiveCamera, OrbitCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import { updateCameras, type RenderPlugin } from '@dark-star/render';
import { Rotation3 } from '@dark-star/transforms3';

import { Battlefield } from '../config/battlefield.resource';
import { Projectile } from '../projectiles/projectile.tag';

import { frameCamera } from './camera';
import { CameraControls } from './camera-controls.component';

/**
 * Publish spawns and removals in time for this frame. The World parameter
 * conflicts with every command producer, so the phase order covers new
 * gameplay systems without listing them here.
 */
export const commitScene = system([World], async (world) => {
	await world.sync.commit();
});

/** Widen the view on portrait displays and keep the eye above the battlefield. */
export const createCameraFraming = (canvas?: HTMLCanvasElement) =>
	query()
		.with(ActiveCamera, CameraControls, OrbitCamera3, PerspectiveCamera3)
		.select(write(CameraControls), write(OrbitCamera3), write(PerspectiveCamera3))
		.system([read(Battlefield)], (views, battlefield) => {
			const aspect = canvas?.width && canvas.height ? canvas.width / canvas.height : 1;
			views.each((controls, orbit, lens) => {
				frameCamera(orbit, controls, battlefield.camera, lens.fovY, aspect);
				lens.near = Math.max(0.5, controls.zoom * 0.018);
			});
		})
		.forceOnMainThread();

const projectiles = query()
	.with(Projectile, Rotation3)
	.select(write(Rotation3));

/** Keep the projectile quads facing the battlefield camera as it orbits the map. */
export const createFaceCamera = (renderer: RenderPlugin) =>
	query()
		.with(ActiveCamera, CameraControls, Rotation3)
		.select(read(Rotation3))
		.system([projectiles], (views, shots) => {
			views.each(rotation => {
				for (const [count, rotations] of shots) {
					for (let row = 0; row < count; row++) {
						rotations.x[row] = rotation.x;
						rotations.y[row] = rotation.y;
						rotations.z[row] = rotation.z;
						rotations.w[row] = rotation.w;
					}
				}
			});
		})
		.forceOnMainThread()
		.after(updateCameras)
		.before(renderer.prepare);
