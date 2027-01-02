import { prefab } from '@dark-star/ecs';
import { Mesh, ParticleEmitter } from '@dark-star/graphics';
import { Velocity3 } from '@dark-star/kinematics3';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { Damage } from '../combat/damage.component';
import { Lifetime } from '../projectiles/lifetime.component';
import { Projectile } from '../projectiles/projectile.tag';

/** Velocity determines the shot's trajectory while its billboard rotates to face the camera. */
export const ProjectilePrefab = prefab()
	.with(Projectile)
	.with(Position3)
	.with(Velocity3)
	.with(Damage)
	.with(Lifetime)
	.with(Mesh)
	.with(ParticleEmitter, { emitting: true, rateScale: 1 })
	.with(Rotation3);

export const projectileFields = [Position3, Velocity3, Damage, Lifetime, Mesh, ParticleEmitter] as const;
