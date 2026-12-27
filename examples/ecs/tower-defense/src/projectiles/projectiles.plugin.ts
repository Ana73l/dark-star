import { plugin } from '@dark-star/ecs';

import { CombatPhase } from '../phases';

import { Lifetime } from './lifetime.component';
import { Projectile } from './projectile.tag';
import { ProjectileHit } from './projectile-hit.event';
import { projectileHit } from './projectile-hit.system';
import { projectileMove } from './projectile-move.system';

export const ProjectilesPlugin = plugin((builder) => {
	builder
		.registerComponent(Projectile)
		.registerComponent(Lifetime)
		.registerEvent(ProjectileHit)
		.registerSystem(projectileMove)
		.registerSystem(projectileHit, CombatPhase);
});
