import { Entity, NIL_ID, query, read, write } from '@dark-star/ecs';
import type { EntityId } from '@dark-star/ecs';
import { Position3 } from '@dark-star/transforms3';

import { MatchPhase, MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { CameraAction, CameraInput } from '../renderer/camera-input.event';
import { Camera, isOverview } from '../renderer/camera';
import { ActiveCamera } from '../renderer/active-camera.tag';
import { OrbitCamera } from '../renderer/orbit-camera.component';
import { PerspectiveCamera } from '../renderer/perspective-camera.component';
import { BUILD_CELL_SIZE } from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';

import { BuildGrid, CellStatus } from './build-grid';
import { BuildModeRequested } from './build-mode-requested.event';
import { BuildRequested } from './build-requested.event';
import { BuildPad } from './build-pad.tag';
import { BuildPreview } from './build-preview.component';
import { BuildResult, Purchase } from './build-result.component';
import { SelectedTower } from './selected-tower.component';
import { TURRET_HEIGHT } from './tower';

const pads = query().with(BuildPad, Position3).select(Entity, read(Position3));

/** Picks towers and converts build-mode pointer samples into placement requests. */
export const selectPlacement = query()
    .with(ActiveCamera, OrbitCamera, PerspectiveCamera)
    .select(read(OrbitCamera), read(PerspectiveCamera))
    .system(
        [
            read(CameraInput),
            write(BuildModeRequested),
            read(BuildGrid),
            read(MatchState),
            write(BuildRequested),
            write(BuildResult),
            write(BuildPreview),
            write(SelectedTower),
            pads
        ],
        (cameras, inputs, toggles, grid, match, requests, result, preview, selection, slots) => {
            if (toggles.count > 0) {
                result.mode ^= toggles.count % 2;
                result.status = Purchase.None;
                if (result.mode) {
                    selection.id = NIL_ID;
                }
                toggles.clear();
            }
            const stress = match.phase === MatchPhase.Stress;
            const playing = simulating(match);
            if (!playing || !result.mode) {
                if (preview.cell !== CellStatus.Hidden) {
                    preview.cell = CellStatus.Hidden;
                }
            }
            if (!playing || (stress && !result.mode) || inputs.count === 0) {
                return;
            }

            cameras.each((orbit, perspective) => {
                const camera = new Camera(orbit);
                camera.perspective = 1 / Math.tan(perspective.fov / 2);
                inputs.each(({ action, x, y, aspect, height }) => {
                    const clicked = action === CameraAction.Click;
                    if (
                        (!clicked && action !== CameraAction.Hover) ||
                        isOverview(camera.distance, stress)
                    ) {
                        preview.cell = CellStatus.Hidden;
                        return;
                    }

                    if (stress) {
                        if (!clicked) {
                            return;
                        }
                        camera.update(aspect);
                        let selected: EntityId = NIL_ID;
                        let closest = 18 ** 2;
                        for (const [count, ids, positions] of slots) {
                            for (let pad = 0; pad < count; pad++) {
                                const distance = camera.distanceToPointer(
                                    positions.x[pad],
                                    positions.y[pad],
                                    positions.z[pad],
                                    x,
                                    y,
                                    height
                                );
                                if (distance < closest) {
                                    closest = distance;
                                    selected = ids[pad];
                                }
                            }
                        }
                        if (selected === NIL_ID) {
                            result.status = Purchase.ChoosePad;
                        } else {
                            requests.emit({ pad: selected });
                        }
                        return;
                    }

                    camera.update(aspect);
                    if (!result.mode && !clicked) {
                        return;
                    }
                    const elevation = result.mode ? DEFENSE_HEIGHT : DEFENSE_HEIGHT + TURRET_HEIGHT;
                    const point = camera.pointAtElevation(x, y, elevation);
                    const column = point ? Math.floor(point.x / BUILD_CELL_SIZE) : -1;
                    const row = point ? Math.floor(point.y / BUILD_CELL_SIZE) : -1;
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
    .forceOnMainThread();
