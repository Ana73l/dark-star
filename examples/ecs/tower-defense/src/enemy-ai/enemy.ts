import { archetype } from '@dark-star/ecs';

import { Armor, Enemy, Health } from '../combat/components';
import { Reward } from '../economy/components';
import { Movement, MoveSpeed } from '../movement/components';
import { Material, Mesh } from '../renderer/components';
import { Position, Rotation, Velocity } from '../transforms/components';

import { PathId, PathProgress, WaypointIndex } from './components';

export const EnemyShape = archetype(
	Enemy, Position, Rotation, Movement, Velocity, MoveSpeed, Health, Armor, Reward, PathId, PathProgress, WaypointIndex,
	Mesh, Material
);
export const ENEMY_HEALTH = 24;
