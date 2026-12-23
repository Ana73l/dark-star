import { Time, query, read, write } from '@dark-star/ecs';
import { ActiveCamera, OrbitCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import { CameraProjection3 } from '@dark-star/render';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { MatchPhase, MatchState } from '../core/match-state.component';
import { BATTLEFIELD_DEPTH, SECTOR_NAMES } from '../enemy-ai/path-data';

import { CameraAction, CameraInput } from './camera-input.event';
import { Camera, isOverview } from './camera';
import { CameraControls } from './camera-controls.component';

const view = new CameraProjection3();

export const controlCamera = query()
	.with(ActiveCamera, CameraControls, OrbitCamera3, PerspectiveCamera3, Position3, Rotation3)
	.select(
		write(CameraControls),
		write(OrbitCamera3),
		read(PerspectiveCamera3),
		read(Position3),
		read(Rotation3)
	)
	.system([write(CameraInput), read(MatchState), read(Time)], (cameras, inputs, match, time) => {
		const hasInput = inputs.count > 0;
		cameras.each((controls, orbit, lens, position, rotation) => {
			if (!hasInput && controls.edgeX === 0 && controls.edgeY === 0) {
				return;
			}

			const camera = new Camera(orbit, controls);
			const stress = match.phase === MatchPhase.Stress;
			inputs.each(({ action, x, y, aspect }) => {
				switch (action) {
					case CameraAction.Orbit:
						camera.rotate(x, y);
						break;
					case CameraAction.Pan:
						camera.pan(x, y);
						break;
					case CameraAction.Zoom:
						camera.zoom(x);
						break;
					case CameraAction.EdgeScroll:
						controls.edgeX = x;
						controls.edgeY = y;
						break;
					case CameraAction.Sector:
						camera.focusSector(x, stress);
						break;
					case CameraAction.Overview:
						if (isOverview(controls.zoom, stress)) {
							camera.focusSector(controls.sector, stress);
						} else {
							camera.overview(stress);
						}
						break;
					case CameraAction.Click:
						if (isOverview(controls.zoom, stress)) {
							view.set(position, rotation, lens, aspect);
							const focusedZ = camera.focusGround(view, x, y, stress);
							if (stress && focusedZ !== undefined) {
								controls.sector = Math.floor(
									(-focusedZ * SECTOR_NAMES.length) / BATTLEFIELD_DEPTH
								);
							}
						}
						break;
				}
			});
			if (controls.edgeX !== 0 || controls.edgeY !== 0) {
				camera.scrollEdge(controls.edgeX, controls.edgeY, time.deltaSeconds);
			}
		});

		if (hasInput) {
			inputs.clear();
		}
	})
	.forceOnMainThread();
