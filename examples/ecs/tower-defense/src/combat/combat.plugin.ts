import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { aimTurrets, positionTurrets } from './aim.system';
import { applyDamage } from './apply-damage.system';
import { Armor, Damage, Enemy, FireCooldown, FireRate, Health, Range, Target, Turret } from './components';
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
