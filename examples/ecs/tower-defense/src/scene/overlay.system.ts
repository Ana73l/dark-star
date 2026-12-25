import { NIL_ID, query, read, system, tag, write } from '@dark-star/ecs';
import { Mesh, Tint } from '@dark-star/graphics';
import { updateAnimations, updateCameras } from '@dark-star/render';
import { Position3 } from '@dark-star/transforms3';

import { CellStatus } from '../building/build-grid';
import { BuildPreview } from '../building/build-preview.component';
import { BuildResult } from '../building/build-result.component';
import { SelectedTower } from '../building/selected-tower.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { cellCenter } from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { isOverview } from './camera';
import { toLinear } from './color';
import { CameraControls } from './camera-controls.component';
import { commitScene } from './scene.system';

export const PlacementGrid = tag();
export const PlacementCursor = tag();

const cameras = query().with(CameraControls).select(read(CameraControls));
const grids = query().with(PlacementGrid, Mesh).select(write(Mesh));
const cursors = query()
	.with(PlacementCursor, Mesh, Position3, Tint)
	.select(write(Mesh), write(Position3), write(Tint));

const available = [toLinear(0.22), 1, toLinear(0.46)];
const occupied = [1, toLinear(0.23), toLinear(0.19)];
const selection = [1, toLinear(0.78), toLinear(0.34)];

/** Keep the two campaign overlays alive and clear their mesh IDs while hidden. */
export const updatePlacement = system(
	[
		cameras,
		grids,
		cursors,
		read(BattlefieldMeshes),
		read(MatchState),
		read(BuildResult),
		read(BuildPreview),
		read(SelectedTower)
	],
	(cameras, grids, cursors, meshes, match, build, preview, selected) => {
		if (match.phase === MatchPhase.Stress) {
			return;
		}

		const active = match.phase === MatchPhase.Preparation || match.phase === MatchPhase.Assault;
		cameras.each((controls) => {
			const showGrid =
				active && !!build.mode && !match.paused && !isOverview(controls.zoom, false);
			grids.each((mesh) => {
				mesh.asset = showGrid ? meshes.buildGrid : 0;
			});
			cursors.each((mesh, position, tint) => {
				const showCursor = showGrid
					? preview.cell === CellStatus.Open || preview.cell === CellStatus.Occupied
					: active && selected.id !== NIL_ID;
				mesh.asset = showCursor ? meshes.buildCursor : 0;
				if (!showCursor) {
					return;
				}

				const cell = showGrid ? preview : selected;
				const color = showGrid
					? preview.cell === CellStatus.Occupied
						? occupied
						: available
					: selection;
				position.x = cellCenter(cell.column);
				position.y = DEFENSE_HEIGHT + 0.13;
				position.z = -cellCenter(cell.row);
				tint.r = color[0];
				tint.g = color[1];
				tint.b = color[2];
				tint.a = 1;
			});
		});
	}
)
	.forceOnMainThread()
	.after(commitScene)
	.before(updateAnimations, updateCameras);
