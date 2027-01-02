import { read, system, write } from '@dark-star/ecs';
import { ParticleBurst3 } from '@dark-star/graphics';
import { ParticleSettings } from '@dark-star/render';

import { applyDamage } from '../combat/apply-damage.system';
import { MatchState } from '../core/match-state.component';
import { ProjectileHit } from '../projectiles/projectile-hit.event';

import { BattlefieldMeshes } from './battlefield-meshes.singleton';

// Lift the flash above the creature so its body doesn't hide the burst.
const IMPACT_HEIGHT = 2.25;

/**
 * Pauses projectile trails and impact bursts with the match.
 *
 * @remarks
 * The world continues ticking so the camera still responds to input. Freezing the particle
 * clock keeps existing smoke and trails at their current age.
 */
export const pauseImpacts = system([read(MatchState), write(ParticleSettings)], (match, particles) => {
	particles.paused = !!match.paused;
});

/**
 * Plays one impact effect at each recorded hit after damage has been applied.
 *
 * @remarks
 * Read positions from the hit stream because the target may already be gone. Clear the hits
 * after the final consumer has read them. The renderer consumes the separate burst stream once
 * for all cameras.
 */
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
