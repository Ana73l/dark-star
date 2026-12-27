import { NIL_ID, World, read, system, write } from '@dark-star/ecs';
import { Tint } from '@dark-star/graphics';

import { Damage } from '../combat/damage.component';
import { FireRate } from '../combat/fire-rate.component';
import { Range } from '../combat/range.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Gold } from '../economy/gold.component';
import { toLinear } from '../scene/color';

import { BuildResult, Purchase } from './build-result.component';
import { placeTower } from './place-tower.system';
import { SelectedTower } from './selected-tower.component';
import { TowerLevel } from './tower-level.component';
import { TOWER_LEVELS } from './tower-levels';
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
			registry.setComponent(tower, Tint, {
				r: toLinear(red), g: toLinear(green), b: toLinear(blue), a: 1
			});
			level.rank++;
			gold.value -= next.cost;
			result.status = Purchase.Upgraded;
		});
		requests.clear();
	}
)
	.after(placeTower);
