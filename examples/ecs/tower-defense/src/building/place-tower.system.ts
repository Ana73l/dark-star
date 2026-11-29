import { World, read, system, write } from '@dark-star/ecs';

import { MatchPhase, MatchState } from '../core/components';
import { Gold } from '../economy/components';
import { cellCenter } from '../terrain/campaign-terrain';
import { DEFENSE_HEIGHT } from '../terrain/defense-terrain';
import { Position } from '../transforms/components';

import { BuildGrid, CellStatus } from './build-grid';
import { BuildRequested } from './build-requested.event';
import { BuildPad, BuildPreview, BuildResult, Purchase } from './components';
import { createTower } from './tower';
import { TOWER_COST } from './tower-levels';

export const placeTower = system(
	[World, write(BuildRequested), write(Gold), write(BuildResult), read(MatchState), write(BuildGrid), write(BuildPreview)],
	(main, requests, gold, result, match, grid, preview) => {
		const { registry } = main;
		requests.each(({ column, row, pad }) => {
			if (match.paused || match.phase === MatchPhase.Victory || match.phase === MatchPhase.Defeat) {
				result.status = Purchase.Paused;
				return;
			}

			const stress = match.phase === MatchPhase.Stress;
			const cell = stress
				? (registry.hasComponent(pad, BuildPad) ? CellStatus.Open : CellStatus.Occupied)
				: grid.status(column, row);
			if (cell !== CellStatus.Open) {
				result.status = cell === CellStatus.Occupied ? Purchase.Occupied : Purchase.Blocked;
				return;
			}
			if (gold.value < TOWER_COST) {
				result.status = Purchase.InsufficientGold;
				return;
			}

			if (stress) {
				const { x, y, z } = registry.getComponent(pad, Position)!;
				createTower(registry, x, y, z, 0);
				registry.destroyEntity(pad);
			} else {
				const tower = createTower(registry, cellCenter(column), cellCenter(row), DEFENSE_HEIGHT, 0);
				grid.occupy(column, row, tower);
				if (preview.cell === CellStatus.Open && preview.column === column && preview.row === row) {
					preview.cell = CellStatus.Occupied;
				}
			}

			gold.value -= TOWER_COST;
			result.status = Purchase.Built;
		});
		if (requests.count > 0) {
			requests.clear();
		}
	}
);
