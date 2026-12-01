import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { Velocity } from '../transforms/velocity.component';

import { applyMovement } from './apply-movement.system';
import { applyVelocity } from './apply-velocity.system';
import { MoveSpeed } from './move-speed.component';
import { Movement } from './movement.component';

export const MovementPlugin = (worldBuilder: WorldBuilder<WorldContext>): void => {
    worldBuilder
        .registerComponent(Velocity)
        .registerComponent(Movement)
        .registerComponent(MoveSpeed)
        .registerSystem(applyVelocity)
        .registerSystem(applyMovement);
};
