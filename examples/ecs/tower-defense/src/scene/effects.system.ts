import { read, system, write } from '@dark-star/ecs';
import { ParticleBurst3 } from '@dark-star/graphics';
import { ParticleSettings } from '@dark-star/render';

import { applyDamage } from '../combat/apply-damage.system';
import { MatchState } from '../core/match-state.component';
import { ProjectileHit } from '../projectiles/projectile-hit.event';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';

// Lift the flash above the creature so its body doesn't hide the burst.
const IMPACT_HEIGHT = 2.25;

/** Freeze live bursts while leaving the world clock available to camera controls. */
export const pauseImpacts = system([read(MatchState), write(ParticleSettings)], (match, particles) => {
	particles.paused = !!match.paused;
});

/** Use the hit position even if the enemy died before the renderer draws this frame. */
export const showImpacts = system(
	[write(ProjectileHit), read(BattlefieldMeshes), write(ParticleBurst3)],
	(hits, meshes, bursts) => {
		if (!hits.count) {
			return;
		}

		for (const [count, positions] of hits) {
			for (let row = 0; row < count; row++) {
				bursts.emit({
					effect: meshes.impact,
					x: Number(positions.x[row]),
					y: Number(positions.y[row]) + IMPACT_HEIGHT,
					z: Number(positions.z[row])
				});
			}
		}
		hits.clear();
	}
)
	.after(applyDamage)
	.forceOnMainThread();
