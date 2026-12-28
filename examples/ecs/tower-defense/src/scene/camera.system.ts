import { Time, query, read, write } from '@dark-star/ecs';
import { ActiveCamera, OrbitCamera3, PerspectiveCamera3 } from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { Battlefield } from '../config/battlefield.resource';

import {
	CameraPicking,
	focusGround,
	focusSector,
	isOverview,
	pan,
	rotate,
	scrollEdge,
	showOverview,
	zoom
} from './camera';
import { CameraAction, CameraInput } from './camera-input.event';
import { CameraControls } from './camera-controls.component';

export const controlCamera = query()
	.with(ActiveCamera, CameraControls, OrbitCamera3, PerspectiveCamera3, Position3, Rotation3)
	.select(
		write(CameraControls),
		write(OrbitCamera3),
		read(PerspectiveCamera3),
		read(Position3),
		read(Rotation3)
	)
	.system(
		[write(CameraInput), write(CameraPicking), read(Battlefield), read(Time)],
		(cameras, inputs, view, battlefield, time) => {
			const layout = battlefield.camera;
			const hasInput = inputs.count > 0;

			cameras.each((controls, orbit, lens, position, rotation) => {
				if (!hasInput && controls.edgeX === 0 && controls.edgeY === 0) {
					return;
				}

				inputs.each(({ action, x, y, aspect }) => {
					switch (action) {
						case CameraAction.Orbit:
							rotate(orbit, x, y);
							break;
						case CameraAction.Pan:
							pan(orbit, controls, x, y);
							break;
						case CameraAction.Zoom:
							zoom(controls, x);
							break;
						case CameraAction.EdgeScroll:
							controls.edgeX = x;
							controls.edgeY = y;
							break;
						case CameraAction.Sector:
							focusSector(orbit, controls, layout, x);
							break;
						case CameraAction.Overview:
							if (isOverview(controls)) {
								focusSector(orbit, controls, layout, controls.sector);
							} else {
								showOverview(orbit, controls, layout);
							}
							break;
						case CameraAction.Click:
							if (isOverview(controls)) {
								view.set(position, rotation, lens, aspect);
								focusGround(orbit, controls, layout, view, x, y);
							}
							break;
					}
				});
				if (controls.edgeX !== 0 || controls.edgeY !== 0) {
					scrollEdge(orbit, controls, time.deltaSeconds);
				}
			});

			if (hasInput) {
				inputs.clear();
			}
		}
	)
	.forceOnMainThread();
