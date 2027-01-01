import { plugin } from '@dark-star/ecs';

import { CombatPhase } from '../phases';

import { aimTurrets, positionTurrets } from './aim.system';
import { applyDamage } from './apply-damage.system';
import { Armor } from './armor.component';
import { Boss } from './boss.tag';
import { Damage } from './damage.component';
import { Enemy } from './enemy.tag';
import { FireCooldown } from './fire-cooldown.component';
import { FireRate } from './fire-rate.component';
import { Health } from './health.component';
import { Range } from './range.component';
import { Target } from './target.component';
import { Turret } from './turret.component';
import { EnemyKilled } from './enemy-killed.event';
import { fire, rotateTurrets } from './fire.system';

export const CombatPlugin = plugin((builder) => {
	builder
		.registerComponent(Enemy)
		.registerComponent(Boss)
		.registerComponent(Health)
		.registerComponent(Armor)
		.registerComponent(Damage)
		.registerComponent(Range)
		.registerComponent(FireRate)
		.registerComponent(FireCooldown)
		.registerComponent(Target)
		.registerComponent(Turret)
		.registerEvent(EnemyKilled)
		.registerSystem(positionTurrets)
		.registerSystem(aimTurrets, CombatPhase)
		.registerSystem(rotateTurrets, CombatPhase)
		.registerSystem(fire, CombatPhase)
		.registerSystem(applyDamage, CombatPhase);
});
