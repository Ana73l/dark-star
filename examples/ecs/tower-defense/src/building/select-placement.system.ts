import { Entity, NIL_ID, query, read, write, type EntityId } from '@dark-star/ecs';
import { ActiveCamera, PerspectiveCamera3 } from '@dark-star/graphics';
import type { CameraProjection3 } from '@dark-star/render';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { updatePause } from '../core/update-pause.system';
import { CameraAction, CameraInput } from '../scene/camera-input.event';
import { CameraPicking, isOverview, pointAtElevation } from '../scene/camera';
import { CameraControls } from '../scene/camera-controls.component';
import { BUILD_CELL_SIZE } from '../terrain/build-cells';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import { BuildGrid, CellStatus } from './build-grid';
import { BuildModeRequested } from './build-mode-requested.event';
import { BuildRequested } from './build-requested.event';
import { BuildPad } from './build-pad.tag';
import { BuildPreview } from './build-preview.component';
import { BuildResult, Purchase } from './build-result.component';
import { SelectedTower } from './selected-tower.component';
import { TURRET_HEIGHT } from './tower';

const PAD_RADIUS_PIXELS = 18;
const pads = query().with(BuildPad, Position3).select(Entity, read(Position3));

/** Give the closest visible pad under the pointer priority over the grid. */
const pickPad = (
	view: CameraProjection3,
	slots: ReturnType<typeof pads.resolve>,
	x: number,
	y: number,
	aspect: number,
	height: number
): EntityId => {
	const pixels = height / 2;
	let selected: EntityId = NIL_ID;
	let closest = PAD_RADIUS_PIXELS ** 2;
	for (const [count, ids, positions] of slots) {
		for (let pad = 0; pad < count; pad++) {
			const point = view.project(
				positions.x[pad],
				positions.y[pad],
				positions.z[pad]
			);
			if (!point) {
				continue;
			}

			const distance =
				((point.x - x) * pixels * aspect) ** 2 +
				((point.y - y) * pixels) ** 2;
			if (distance < closest) {
				closest = distance;
				selected = ids[pad];
			}
		}
	}
	return selected;
};

/** Picks towers and converts build-mode pointer samples into placement requests. */
export const selectPlacement = query()
	.with(ActiveCamera, CameraControls, PerspectiveCamera3, Position3, Rotation3)
	.select(read(CameraControls), read(PerspectiveCamera3), read(Position3), read(Rotation3))
	.system(
		[
			read(CameraInput),
			write(CameraPicking),
			write(BuildModeRequested),
			read(BuildGrid),
			read(MatchState),
			write(BuildRequested),
			write(BuildResult),
			write(BuildPreview),
			write(SelectedTower),
			pads
		],
		(cameras, inputs, view, toggles, grid, match, requests, result, preview, selection, slots) => {
			if (toggles.count > 0) {
				result.mode ^= toggles.count % 2;
				result.status = Purchase.None;
				if (result.mode) {
					selection.id = NIL_ID;
				}
				toggles.clear();
			}
			const playing = simulating(match);
			if (!playing || !result.mode) {
				if (preview.cell !== CellStatus.Hidden) {
					preview.cell = CellStatus.Hidden;
				}
			}
			if (!playing || (!grid.enabled && !result.mode) || inputs.count === 0) {
				return;
			}

			cameras.each((controls, lens, position, rotation) => {
				inputs.each(({ action, x, y, aspect, height }) => {
					const clicked = action === CameraAction.Click;
					if (
						(!clicked && action !== CameraAction.Hover) ||
						isOverview(controls)
					) {
						preview.cell = CellStatus.Hidden;
						return;
					}

					if (!clicked && (!grid.enabled || !result.mode)) {
						return;
					}

					view.set(position, rotation, lens, aspect);
					if (clicked && result.mode) {
						const pad = pickPad(view, slots, x, y, aspect, height);
						if (pad !== NIL_ID) {
							requests.emit({ pad });
							return;
						}
						if (!grid.enabled) {
							result.status = Purchase.ChoosePad;
							return;
						}
					}

					const elevation = result.mode ? DEFENSE_HEIGHT : DEFENSE_HEIGHT + TURRET_HEIGHT;
					const point = pointAtElevation(view, x, y, elevation);
					const column = point ? Math.floor(point.x / BUILD_CELL_SIZE) : -1;
					const row = point ? Math.floor(-point.z / BUILD_CELL_SIZE) : -1;
					if (!result.mode) {
						selection.id = grid.towerAt(column, row);
						if (selection.id !== NIL_ID) {
							selection.column = column;
							selection.row = row;
						}
						result.status = Purchase.None;
						return;
					}
					const cell = grid.status(column, row);
					if (cell !== preview.cell || column !== preview.column || row !== preview.row) {
						result.status = Purchase.None;
					}
					preview.cell = cell;
					if (cell !== CellStatus.Blocked) {
						preview.column = column;
						preview.row = row;
					}
					if (clicked) {
						if (cell === CellStatus.Blocked) {
							result.status = Purchase.Blocked;
						} else if (cell === CellStatus.Occupied) {
							result.status = Purchase.Occupied;
						} else {
							requests.emit({ column, row });
						}
					}
				});
			});
		}
	)
	.forceOnMainThread()
	.after(updatePause);
