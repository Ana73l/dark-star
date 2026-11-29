import { NIL_ID, World, read, system, write } from '@dark-star/ecs';

import { Damage, FireRate, Range } from '../combat/components';
import { MatchPhase, MatchState, simulating } from '../core/components';
import { Gold } from '../economy/components';
import { Material } from '../renderer/components';

import { BuildResult, Purchase, SelectedTower } from './components';
import { TOWER_LEVELS, TowerLevel } from './tower-levels';
import { UpgradeRequested } from './upgrade-requested.event';

export const upgradeTower = system(
	[World, write(UpgradeRequested), read(SelectedTower), read(MatchState), write(Gold), write(BuildResult)],
	(world, requests, selected, match, gold, result) => {
		if (requests.count === 0) {
			return;
		}
		const { registry } = world;
		requests.each(({ tower }) => {
			if (!simulating(match) || match.phase === MatchPhase.Stress || tower === NIL_ID || selected.id !== tower) {
				return;
			}
			const level = registry.getComponent(tower, TowerLevel);
			if (!level) {
				return;
			}
			const next = TOWER_LEVELS[level.rank + 1];
			if (!next || gold.value < next.cost) {
				return;
			}

			const [red, green, blue] = next.tint;
			registry.setComponent(tower, Damage, { value: next.damage });
			registry.setComponent(tower, Range, { value: next.range });
			registry.setComponent(tower, FireRate, { shotsPerSecond: next.shotsPerSecond });
			registry.setComponent(tower, Material, { red, green, blue });
			level.rank++;
			gold.value -= next.cost;
			result.status = Purchase.Upgraded;
		});
		requests.clear();
	}
);
