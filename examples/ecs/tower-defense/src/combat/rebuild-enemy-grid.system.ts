import { Entity, query, read, system, write } from '@dark-star/ecs';
import { Position3 } from '@dark-star/transforms3';

import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { applyMovement } from '../movement/apply-movement.system';

import { Enemy } from './enemy.tag';
import { EnemyGrid, EnemyGridPartitions } from './enemy-grid';

const enemies = query()
	.with(Enemy, Position3)
	.select(Entity, read(Position3));

export const prepareEnemyGrid = enemies
	.system([write(EnemyGrid), read(MatchState)], (rows, grid, match) => grid.prepare(rows, simulating(match)))
	.forceOnMainThread()
	.after(applyMovement);

export const countEnemyGrid = system(
	[write(EnemyGridPartitions), enemies],
	(partition, rows) => partition.count(rows)
)
	.parallel()
	.after(prepareEnemyGrid);

export const assignEnemyGridOffsets = system([write(EnemyGrid)], (grid) => grid.assignOffsets())
	.forceOnMainThread()
	.after(countEnemyGrid);

export const rebuildEnemyGrid = system([write(EnemyGridPartitions)], (partition) => partition.pack())
	.parallel()
	.after(assignEnemyGridOffsets);
