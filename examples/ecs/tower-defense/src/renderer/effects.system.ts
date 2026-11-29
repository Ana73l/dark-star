import { Entity, EntityCommands, archetype, query, read, system, write } from '@dark-star/ecs';

import { applyDamage } from '../combat/apply-damage.system';
import { Time } from '../core/time.component';
import { ProjectileHit } from '../projectiles/projectile-hit.event';
import { Position } from '../transforms/position.component';

import { Impact } from './impact.component';
import { Material } from './material.component';
import { Mesh, MeshAsset } from './mesh.component';

const ImpactShape = archetype(Position, Impact, Mesh, Material);

export const showImpacts = system([write(ProjectileHit), EntityCommands], (hits, commands) => {
	if (hits.count === 0) {
		return;
	}
	hits.each(({ x, y, z }) => {
		commands.spawn(ImpactShape, (position, impact, mesh, material) => {
			position.x = x;
			position.y = y;
			position.z = z + 0.5;
			impact.seconds = 0.20;
			mesh.asset = MeshAsset.Impact;
			material.red = material.green = material.blue = 1;
		});
	});
	hits.clear();
}).forceOnMainThread().after(applyDamage);

export const expireImpacts = query().with(Impact).select(Entity, write(Impact))
	.system([read(Time), EntityCommands], (effects, time, commands) => {
		for (const [count, ids, impacts] of effects) {
			for (let row = 0; row < count; row++) {
				impacts.seconds[row] -= time.deltaSeconds;
				if (impacts.seconds[row] <= 0) {
					commands.destroy(ids[row]);
				}
			}
		}
	}).forceOnMainThread();
