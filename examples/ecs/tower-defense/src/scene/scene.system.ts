import { World, query, read, system, write } from '@dark-star/ecs';
import { ActiveCamera, OrbitCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import { updateCameras, type RenderPlugin } from '@dark-star/render';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { Battlefield } from '../config/battlefield.resource';
import { Projectile } from '../projectiles/projectile.tag';

import { frameCamera } from './camera';
import { CameraControls } from './camera-controls.component';
import { ImpactEmitter } from './impact-emitter.resource';
import { Impact } from './impact.component';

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

const billboards = query()
	.with(Rotation3)
	.withAny(Projectile, Impact)
	.select(write(Rotation3), read(Impact));

/** Align the effect quads with the battlefield camera before instance extraction. */
export const createFaceCamera = (renderer: RenderPlugin, canvas?: HTMLCanvasElement) =>
	query()
		.with(ActiveCamera, CameraControls, Rotation3, Position3, PerspectiveCamera3)
		.select(read(Rotation3), read(Position3), read(PerspectiveCamera3))
		.system([billboards, write(ImpactEmitter)], (views, effects, emitter) => {
			views.each((rotation, position, lens) => {
				if (canvas?.width && canvas.height) {
					emitter.setCamera(position, rotation, lens, canvas.width / canvas.height);
				}

				for (const [count, rotations, impacts] of effects) {
					if (!impacts) {
						for (let row = 0; row < count; row++) {
							rotations.x[row] = rotation.x;
							rotations.y[row] = rotation.y;
							rotations.z[row] = rotation.z;
							rotations.w[row] = rotation.w;
						}
						continue;
					}

					// Compose the camera orientation with a rotation around the quad's local +Z.
					for (let row = 0; row < count; row++) {
						const sin = impacts.sinHalfRoll[row];
						const cos = impacts.cosHalfRoll[row];
						rotations.x[row] = rotation.x * cos + rotation.y * sin;
						rotations.y[row] = rotation.y * cos - rotation.x * sin;
						rotations.z[row] = rotation.z * cos + rotation.w * sin;
						rotations.w[row] = rotation.w * cos - rotation.z * sin;
					}
				}
			});
		})
		.forceOnMainThread()
		.after(updateCameras)
		.before(renderer.prepare);
