import { prefab } from '@dark-star/ecs';
import { Mesh, Tint } from '@dark-star/graphics';
import { Acceleration3, Velocity3 } from '@dark-star/kinematics3';
import { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

import { Impact } from '../scene/impact.component';

/** Only the sparks accelerate. All three layers share the same billboard and lifetime systems. */
const particle = prefab()
	.with(Position3)
	.with(Velocity3)
	.with(Scale3, { z: 1 })
	.with(Mesh)
	.with(Rotation3);

/** An expanding orange burst marks the hit immediately. */
export const FlashPrefab = particle
	.with(Impact, { startSize: 6, endSize: 10 })
	.with(Tint, { r: 1, g: 1, b: 1, a: 1 });

/** Smoke fades in behind the flash and drifts above the road. */
export const SmokePrefab = particle
	.with(Impact, { startSize: 2, endSize: 6, fadeIn: 0.1 })
	.with(Tint, { r: 0.32, g: 0.28, b: 0.24, a: 0 });

/** Hot fragments shrink as gravity bends their trajectories back toward the ground. */
export const SparkPrefab = particle
	.with(Impact, { startSize: 1.6, endSize: 0.2 })
	.with(Tint, { r: 1, g: 0.55, b: 0.12, a: 1 })
	.with(Acceleration3, { y: -48 });

export const impactFields = [Position3, Velocity3, Mesh, Scale3, Impact] as const;
