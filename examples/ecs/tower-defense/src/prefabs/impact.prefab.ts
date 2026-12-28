import { prefab } from '@dark-star/ecs';
import { Mesh } from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { Impact } from '../scene/impact.component';

/** A short-lived billboard marks the point where a projectile hit an enemy. */
export const ImpactPrefab = prefab()
	.with(Position3)
	.with(Impact, { seconds: 0.2 })
	.with(Mesh)
	.with(Rotation3);

export const impactFields = [Position3, Mesh] as const;
