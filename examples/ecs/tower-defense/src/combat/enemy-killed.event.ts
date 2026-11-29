import { event, uint16, uint64 } from '@dark-star/ecs';

export const EnemyKilled = event({ entity: uint64, reward: uint16 });
