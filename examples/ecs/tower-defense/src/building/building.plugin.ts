import { plugin } from '@dark-star/ecs';

import { updatePause } from '../core/update-pause.system';
import { controlCamera } from '../renderer/camera.system';

import { BuildGrid, CellStatus } from './build-grid';
import { BuildModeRequested } from './build-mode-requested.event';
import { BuildRequested } from './build-requested.event';
import { BuildPad } from './build-pad.tag';
import { BuildPreview } from './build-preview.component';
import { BuildResult, Purchase } from './build-result.component';
import { SelectedTower } from './selected-tower.component';
import { placeTower } from './place-tower.system';
import { selectPlacement } from './select-placement.system';
import { ChildOf } from './child-of.relationship';
import { TowerBase } from './tower-base.tag';
import { TowerLevel } from './tower-level.component';
import { UpgradeRequested } from './upgrade-requested.event';
import { upgradeTower } from './upgrade-tower.system';

selectPlacement.after(updatePause).before(controlCamera, placeTower);
upgradeTower.after(selectPlacement, placeTower);

export const BuildingPlugin = plugin((builder) => {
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
        .registerSystem(selectPlacement)
        .registerSystem(placeTower)
        .registerSystem(upgradeTower);
});
