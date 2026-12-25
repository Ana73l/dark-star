import { World, query, read, system, write } from '@dark-star/ecs';
import { ActiveCamera, OrbitCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import { updateAnimations, updateCameras, type RenderPlugin } from '@dark-star/render';
import { Rotation3 } from '@dark-star/transforms3';

import { upgradeTower } from '../building/upgrade-tower.system';
import { fire } from '../combat/fire.system';
import { grantReward } from '../economy/grant-reward.system';
import { spawnWave } from '../enemy-ai/spawn-wave.system';
import { Projectile } from '../projectiles/projectile.tag';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import { CameraControls } from './camera-controls.component';
import { controlCamera } from './camera.system';
import { expireImpacts, showImpacts } from './effects.system';
import { Impact } from './impact.component';

/** Publish queued spawns and removals before the renderer reads the scene for this tick. */
export const commitScene = system([World], async (world) => {
	await world.sync.commit();
})
	.forceOnMainThread()
	.after(controlCamera, upgradeTower, spawnWave, grantReward, showImpacts, expireImpacts, fire);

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
				orbit.targetY = Math.max(2, DEFENSE_HEIGHT + 6 - elevation);
				lens.near = Math.max(0.5, controls.zoom * 0.018);
			});
		})
		.forceOnMainThread()
		.after(commitScene)
		.before(updateAnimations, updateCameras);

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
