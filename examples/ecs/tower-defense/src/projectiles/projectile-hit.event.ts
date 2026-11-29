import { event, float32, uint64 } from '@dark-star/ecs';

export const ProjectileHit = event({
    target: uint64,
    amount: float32,
    x: float32,
    y: float32,
    z: float32
});
