import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { aimTurrets, positionTurrets } from './aim.system';
import { applyDamage } from './apply-damage.system';
import { Armor } from './armor.component';
import { Damage } from './damage.component';
import { Enemy } from './enemy.tag';
import { FireCooldown } from './fire-cooldown.component';
import { FireRate } from './fire-rate.component';
import { Health } from './health.component';
import { Range } from './range.component';
import { Target } from './target.component';
import { Turret } from './turret.component';
import { EnemyKilled } from './enemy-killed.event';
import { EnemyGrid } from './enemy-grid';
import { fire, rotateTurrets } from './fire.system';
import { assignEnemyGridOffsets, countEnemyGrid, prepareEnemyGrid, rebuildEnemyGrid } from './rebuild-enemy-grid.system';

export const CombatPlugin = (builder: WorldBuilder<WorldContext>): void => {
	builder.registerComponent(Enemy).registerComponent(Health).registerComponent(Armor).registerComponent(Damage)
		.registerComponent(Range).registerComponent(FireRate).registerComponent(FireCooldown)
		.registerComponent(Target).registerComponent(Turret).registerResource(EnemyGrid).registerEvent(EnemyKilled)
		.registerSystem(prepareEnemyGrid).registerSystem(countEnemyGrid)
		.registerSystem(assignEnemyGridOffsets).registerSystem(rebuildEnemyGrid)
		.registerSystem(positionTurrets).registerSystem(aimTurrets).registerSystem(rotateTurrets)
		.registerSystem(fire).registerSystem(applyDamage);
};
