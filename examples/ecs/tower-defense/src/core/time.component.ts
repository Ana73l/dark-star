import { float32, singleton } from '@dark-star/ecs';

export const Time = singleton({ deltaSeconds: float32 });
