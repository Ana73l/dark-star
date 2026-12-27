import {
	Entity,
	EntityCommands,
	Time,
	prefab,
	query,
	read,
	system,
	write
} from '@dark-star/ecs';
import { Mesh } from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { applyDamage } from '../combat/apply-damage.system';
import { ProjectileHit } from '../projectiles/projectile-hit.event';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { Impact } from './impact.component';

const ImpactPrefab = prefab()
	.with(Position3)
	.with(Impact, { seconds: 0.2 })
	.with(Mesh)
	.with(Rotation3);

const impactFields = [Position3, Mesh] as const;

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
