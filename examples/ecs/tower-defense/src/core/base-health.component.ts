import { singleton, uint32 } from '@dark-star/ecs';

export const BaseHealth = singleton({ current: uint32, max: uint32 });
