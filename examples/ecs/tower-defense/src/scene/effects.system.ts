import { Entity, EntityCommands, Time, query, read, system, write } from '@dark-star/ecs';

import { applyDamage } from '../combat/apply-damage.system';
import { ImpactPrefab, impactFields } from '../prefabs/impact.prefab';
import { ProjectileHit } from '../projectiles/projectile-hit.event';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { Impact } from './impact.component';

export const showImpacts = system(
	[write(ProjectileHit), EntityCommands, read(BattlefieldMeshes)],
	(hits, commands, meshes) => {
		if (hits.count === 0) {
			return;
		}

		hits.each(({ x, y, z }) => {
			commands.spawn(ImpactPrefab, impactFields, (position, mesh) => {
				position.x = x;
				position.y = y + 0.5;
				position.z = z;
				mesh.asset = meshes.impact;
			});
		});
		hits.clear();
	}
)
	.after(applyDamage)
	.forceOnMainThread();

export const expireImpacts = query()
	.with(Impact)
	.select(Entity, write(Impact))
	.system([read(Time), EntityCommands], (effects, time, commands) => {
		const { deltaSeconds } = time;
		for (const [count, ids, impacts] of effects) {
			for (let row = 0; row < count; row++) {
				impacts.seconds[row] -= deltaSeconds;
				if (impacts.seconds[row] <= 0) {
					commands.destroy(ids[row]);
				}
			}
		}
	})
	.forceOnMainThread();
