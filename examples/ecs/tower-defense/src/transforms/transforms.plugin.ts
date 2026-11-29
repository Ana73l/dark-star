import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { Position } from './position.component';
import { Rotation } from './rotation.component';
import { Scale } from './scale.component';
import { Velocity } from './velocity.component';

export const TransformsPlugin = (worldBuilder: WorldBuilder<WorldContext>): void => {
    worldBuilder
        .registerComponent(Position)
        .registerComponent(Rotation)
        .registerComponent(Scale)
        .registerComponent(Velocity);
};
