import { component, float32 } from '@dark-star/ecs';

export const Turret = component({
    homeYaw: float32,
    yaw: float32,
    pitch: float32,
    currentYaw: float32,
    currentPitch: float32,
    travel: float32
});
