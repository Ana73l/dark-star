import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { applyMovement } from './apply-movement.system';
import { applyVelocity } from './apply-velocity.system';
import { Movement, MoveSpeed } from './components';

export const MovementPlugin = (worldBuilder: WorldBuilder<WorldContext>): void => {
    worldBuilder
        .registerComponent(Movement)
        .registerComponent(MoveSpeed)
        .registerSystem(applyVelocity)
        .registerSystem(applyMovement);
};
