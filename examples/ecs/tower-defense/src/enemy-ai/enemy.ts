import { archetype } from '@dark-star/ecs';

import { Armor } from '../combat/armor.component';
import { Enemy } from '../combat/enemy.tag';
import { Health } from '../combat/health.component';
import { Reward } from '../economy/reward.component';
import { MoveSpeed } from '../movement/move-speed.component';
import { Movement } from '../movement/movement.component';
import { Material } from '../renderer/material.component';
import { Mesh } from '../renderer/mesh.component';
import { Position } from '../transforms/position.component';
import { Rotation } from '../transforms/rotation.component';
import { Velocity } from '../transforms/velocity.component';

import { PathId } from './path-id.component';
import { PathProgress } from './path-progress.component';
import { WaypointIndex } from './waypoint-index.component';

export const EnemyShape = archetype(
	Enemy, Position, Rotation, Movement, Velocity, MoveSpeed, Health, Armor, Reward, PathId, PathProgress, WaypointIndex,
	Mesh, Material
);
export const ENEMY_HEALTH = 24;
