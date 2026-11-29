import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { updatePause } from '../core/update-pause.system';
import { controlCamera } from '../renderer/camera.system';

import { BuildGrid, CellStatus } from './build-grid';
import { BuildModeRequested } from './build-mode-requested.event';
import { BuildRequested } from './build-requested.event';
import { BuildPad, BuildPreview, BuildResult, Purchase, SelectedTower } from './components';
import { placeTower } from './place-tower.system';
import { selectPlacement } from './select-placement.system';
import { ChildOf, TowerBase } from './tower';
import { TowerLevel } from './tower-levels';
import { UpgradeRequested } from './upgrade-requested.event';
import { upgradeTower } from './upgrade-tower.system';

export const BuildingPlugin = (builder: WorldBuilder<WorldContext>): void => {
	builder
		.registerComponent(BuildPad)
		.registerComponent(BuildResult, { status: Purchase.None, mode: 0 })
		.registerComponent(BuildPreview, { cell: CellStatus.Hidden, column: 0, row: 0 })
		.registerComponent(SelectedTower, { id: 0n, column: 0, row: 0 })
		.registerComponent(TowerBase)
		.registerComponent(TowerLevel)
		.registerComponent(ChildOf)
		.registerEvent(BuildRequested)
		.registerEvent(BuildModeRequested)
		.registerEvent(UpgradeRequested)
		.registerResource(BuildGrid)
		.registerSystem(selectPlacement.after(updatePause).before(controlCamera, placeTower))
		.registerSystem(placeTower)
		.registerSystem(upgradeTower.after(selectPlacement, placeTower));
};
