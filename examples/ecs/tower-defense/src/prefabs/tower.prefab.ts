import { from, prefab } from '@dark-star/ecs';
import { Mesh, ShadowCaster3, ShadowReceiver3, Tint } from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { ChildOf } from '../building/child-of.relationship';
import { TowerBase } from '../building/tower-base.tag';
import { TowerLevel } from '../building/tower-level.component';
import { TOWER_LEVELS } from '../building/tower-levels';
import { Damage } from '../combat/damage.component';
import { FireCooldown } from '../combat/fire-cooldown.component';
import { FireRate } from '../combat/fire-rate.component';
import { Range } from '../combat/range.component';
import { Target } from '../combat/target.component';
import { Turret } from '../combat/turret.component';

const stats = TOWER_LEVELS[0];

const TowerBasePrefab = prefab()
	.with(TowerBase)
	.with(Position3)
	.with(Mesh)
	.with(ShadowCaster3)
	.with(ShadowReceiver3);

/** Spawning a tower creates a rotating turret and a separate stationary base. */
export const TowerPrefab = prefab()
	.with(Position3)
	.with(Rotation3)
	.with(Mesh)
	.with(ShadowCaster3)
	.with(ShadowReceiver3)
	.with(Tint, { r: 1, g: 1, b: 1, a: 1 })
	.with(Range, { value: stats.range })
	.with(Target)
	.with(FireRate, { shotsPerSecond: stats.shotsPerSecond })
	.with(FireCooldown)
	.with(Damage, { value: stats.damage })
	.with(Turret)
	.with(ChildOf.outgoing(), TowerBasePrefab);

/** Grid towers carry a rank so the upgrade system can distinguish them from fixed defenses. */
export const UpgradeableTowerPrefab = TowerPrefab.with(TowerLevel);

export const towerFields = [
	Position3,
	Rotation3,
	Mesh,
	Turret,
	from(TowerBasePrefab, Position3, Mesh)
] as const;
