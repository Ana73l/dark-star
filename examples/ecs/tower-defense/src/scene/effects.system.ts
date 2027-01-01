import { Entity, EntityCommands, Time, query, read, system, write } from '@dark-star/ecs';
import { Tint } from '@dark-star/graphics';
import { Scale3 } from '@dark-star/transforms3';

import { applyDamage } from '../combat/apply-damage.system';
import { MatchState } from '../core/match-state.component';
import { ProjectileHit } from '../projectiles/projectile-hit.event';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';
import { ImpactEmitter } from './impact-emitter.resource';
import { Impact } from './impact.component';

/** Consume the hit positions after combat so even a lethal shot produces a burst. */
export const showImpacts = system(
	[write(ProjectileHit), EntityCommands, read(BattlefieldMeshes), write(ImpactEmitter)],
	(hits, commands, meshes, emitter) => {
		if (hits.count === 0) {
			return;
		}

		for (const batch of hits) {
			emitter.emit(commands, batch, meshes);
		}
		hits.clear();
	}
)
	.after(applyDamage)
	.forceOnMainThread();

/** Fade and resize live particles. Kinematics3 handles their motion, including spark gravity. */
export const updateImpacts = query()
	.with(Impact, Scale3, Tint)
	.select(Entity, write(Impact), write(Scale3), write(Tint))
	.system([read(Time), read(MatchState), EntityCommands], (effects, time, match, commands) => {
		const { deltaSeconds } = time;
		if (match.paused || deltaSeconds === 0) {
			return;
		}

		for (const [count, ids, impacts, scales, tints] of effects) {
			for (let row = 0; row < count; row++) {
				const left = impacts.seconds[row] - deltaSeconds;
				if (left <= 0) {
					commands.destroy(ids[row]);
					continue;
				}

				impacts.seconds[row] = left;
				const remaining = left / impacts.duration[row];
				const age = impacts.duration[row] - left;
				const size = impacts.endSize[row] + (impacts.startSize[row] - impacts.endSize[row]) * remaining;
				scales.x[row] = size;
				scales.y[row] = size;
				tints.a[row] = age < impacts.fadeIn[row] ? remaining * age / impacts.fadeIn[row] : remaining;
			}
		}
	})
	.forceOnMainThread();
