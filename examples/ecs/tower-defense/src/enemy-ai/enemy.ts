import { archetype } from '@dark-star/ecs';
import { Point3 } from '@dark-star/geometry3';
import { Mesh } from '@dark-star/graphics';
import { Velocity3 } from '@dark-star/kinematics3';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { Armor } from '../combat/armor.component';
import { Enemy } from '../combat/enemy.tag';
import { Health } from '../combat/health.component';
import { Reward } from '../economy/reward.component';
import { MoveSpeed } from '../movement/move-speed.component';

import { PathId } from './path-id.component';
import { PathProgress } from './path-progress.component';
import { WaypointIndex } from './waypoint-index.component';

export const EnemyShape = archetype(
	Enemy,
	Point3,
	Position3,
	Rotation3,
	Velocity3,
	MoveSpeed,
	Health,
	Armor,
	Reward,
	PathId,
	PathProgress,
	WaypointIndex,
	Mesh
);
export const ENEMY_HEALTH = 24;
