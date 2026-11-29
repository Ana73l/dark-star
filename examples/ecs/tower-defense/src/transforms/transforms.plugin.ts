import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { Position, Rotation, Scale, Velocity } from './components';

export const TransformsPlugin = (worldBuilder: WorldBuilder<WorldContext>): void => {
    worldBuilder
        .registerComponent(Position)
        .registerComponent(Rotation)
        .registerComponent(Scale)
        .registerComponent(Velocity);
};
