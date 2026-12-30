import { NIL_ID, entityLookup, read, system, write } from '@dark-star/ecs';
import { Mesh, Tint } from '@dark-star/graphics';

import { Damage } from '../combat/damage.component';
import { FireRate } from '../combat/fire-rate.component';
import { Range } from '../combat/range.component';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Gold } from '../economy/gold.component';
import { BattlefieldMeshes } from '../scene/battlefield-meshes.singleton';
import { toLinear } from '../scene/color';

import { BuildResult, Purchase } from './build-result.component';
import { placeTower } from './place-tower.system';
import { SelectedTower } from './selected-tower.component';
import { TowerLevel } from './tower-level.component';
import { TOWER_LEVELS } from './tower-levels';
import { UpgradeRequested } from './upgrade-requested.event';

const turrets = entityLookup(
	write(TowerLevel),
	write(Damage),
	write(Range),
	write(FireRate),
	write(Mesh),
	write(Tint)
);

/** Only a selected turret with an upgrade rank can spend gold on the next level. */
export const upgradeTower = system(
	[
		turrets,
		write(UpgradeRequested),
		read(SelectedTower),
		read(MatchState),
		write(Gold),
		write(BuildResult),
		read(BattlefieldMeshes)
	],
	(towers, requests, selected, match, gold, result, meshes) => {
		if (requests.count === 0) {
			return;
		}
		requests.each(({ tower }) => {
			if (!simulating(match) || tower === NIL_ID || selected.id !== tower) {
				return;
			}
			const level = towers.get(tower, TowerLevel);
			if (!level) {
				return;
			}
			const next = TOWER_LEVELS[level.rank + 1];
			if (!next || gold.value < next.cost) {
				return;
			}

			const [red, green, blue] = next.tint;
			towers.get(tower, Damage)!.value = next.damage;
			towers.get(tower, Range)!.value = next.range;
			towers.get(tower, FireRate)!.shotsPerSecond = next.shotsPerSecond;
			const tint = towers.get(tower, Tint)!;
			tint.r = toLinear(red);
			tint.g = toLinear(green);
			tint.b = toLinear(blue);
			tint.a = 1;
			level.rank++;
			const model = level.rank === 1 ? meshes.reinforcedTurret : meshes.heavyTurret;
			if (model) {
				towers.get(tower, Mesh)!.asset = model;
			}
			gold.value -= next.cost;
			result.status = Purchase.Upgraded;
		});
		requests.clear();
	}
)
	.after(placeTower)
	.forceOnMainThread();
