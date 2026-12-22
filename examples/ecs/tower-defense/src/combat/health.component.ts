import { component, float32 } from '@dark-star/ecs';

export const Health = component({
    current: float32,
    max: float32
});
