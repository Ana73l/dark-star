import { World, query, read, system, write } from '@dark-star/ecs';
import { ActiveCamera, OrbitCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import { updateCameras, type RenderPlugin } from '@dark-star/render';
import { Rotation3 } from '@dark-star/transforms3';

import { Projectile } from '../projectiles/projectile.tag';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import { CameraControls } from './camera-controls.component';
import { Impact } from './impact.component';

const CLOSE_UP_DISTANCE = 40;
const SECTOR_DISTANCE = 135;
const CREATURE_HEIGHT = DEFENSE_HEIGHT - 1;
const OVERVIEW_HEIGHT = 2;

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
		.select(read(CameraControls), write(OrbitCamera3), write(PerspectiveCamera3))
		.system((views) => {
			const aspect = canvas?.width && canvas.height ? canvas.width / canvas.height : 1;
			views.each((controls, orbit, lens) => {
				orbit.distance = controls.zoom / Math.min(1, aspect);
				const elevation = Math.sin(orbit.pitch) * orbit.distance;
				// Blend from eye level on the road to the map center as the camera pulls back.
				const fraction = (controls.zoom - CLOSE_UP_DISTANCE) / (SECTOR_DISTANCE - CLOSE_UP_DISTANCE);
				const target = CREATURE_HEIGHT + (OVERVIEW_HEIGHT - CREATURE_HEIGHT) * Math.min(1, Math.max(0, fraction));
				orbit.targetY = Math.max(target, DEFENSE_HEIGHT + 2 - elevation);
				lens.near = Math.max(0.5, controls.zoom * 0.018);
			});
		})
		.forceOnMainThread();

const billboards = query().with(Rotation3).withAny(Projectile, Impact).select(write(Rotation3));

/** Align the effect quads with the battlefield camera before instance extraction. */
export const createFaceCamera = (renderer: RenderPlugin) =>
	query()
		.with(ActiveCamera, CameraControls, Rotation3)
		.select(read(Rotation3))
		.system([billboards], (views, effects) => {
			views.each(({ x, y, z, w }) => {
				for (const [count, rotations] of effects) {
					const { x: xs, y: ys, z: zs, w: ws } = rotations;
					for (let row = 0; row < count; row++) {
						xs[row] = x;
						ys[row] = y;
						zs[row] = z;
						ws[row] = w;
					}
				}
			});
		})
		.forceOnMainThread()
		.after(updateCameras)
		.before(renderer.prepare);
