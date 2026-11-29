import { query, read, write } from '@dark-star/ecs';

import { MatchPhase, MatchState } from '../core/match-state.component';
import { Time } from '../core/time.component';
import { BATTLEFIELD_HEIGHT, SECTOR_NAMES } from '../enemy-ai/path-data';

import { CameraAction, CameraInput } from './camera-input.event';
import { Camera, isOverview } from './camera';
import { ActiveCamera } from './active-camera.tag';
import { OrbitCamera } from './orbit-camera.component';
import { PerspectiveCamera } from './perspective-camera.component';

export const controlCamera = query()
	.with(ActiveCamera, OrbitCamera, PerspectiveCamera)
	.select(write(OrbitCamera), read(PerspectiveCamera))
	.system([write(CameraInput), read(MatchState), read(Time)], (cameras, inputs, match, time) => {
		const hasInput = inputs.count > 0;
		cameras.each((orbit, perspective) => {
			if (!hasInput && orbit.edgeX === 0 && orbit.edgeY === 0) {
				return;
			}

			const camera = new Camera(orbit);
			camera.perspective = 1 / Math.tan(perspective.fov / 2);
			const stress = match.phase === MatchPhase.Stress;
			inputs.each(({ action, x, y, aspect }) => {
				switch (action) {
					case CameraAction.Orbit:
						camera.orbit(x, y);
						break;
					case CameraAction.Pan:
						camera.pan(x, y);
						break;
					case CameraAction.Zoom:
						camera.zoom(x);
						break;
					case CameraAction.EdgeScroll:
						orbit.edgeX = x;
						orbit.edgeY = y;
						break;
					case CameraAction.Sector:
						camera.focusSector(x, stress);
						break;
					case CameraAction.Overview:
						if (isOverview(camera.distance, stress)) {
							camera.focusSector(orbit.sector, stress);
						} else {
							camera.overview(stress);
						}
						break;
					case CameraAction.Click:
						if (isOverview(camera.distance, stress)) {
							camera.update(aspect);
							const focused = camera.focusGround(x, y, stress);
							if (stress && focused !== undefined) {
								orbit.sector = Math.floor((focused * SECTOR_NAMES.length) / BATTLEFIELD_HEIGHT);
							}
						}
						break;
				}
			});
			if (orbit.edgeX !== 0 || orbit.edgeY !== 0) {
				camera.scrollEdge(orbit.edgeX, orbit.edgeY, time.deltaSeconds);
			}
		});

		if (hasInput) {
			inputs.clear();
		}
	})
	.forceOnMainThread();
