import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { BaseHealth } from './base-health.component';
import { MatchState } from './match-state.component';
import { Time } from './time.component';
import { PauseRequested } from './pause-requested.event';
import { updatePause } from './update-pause.system';

export const CorePlugin = (builder: WorldBuilder<WorldContext>): void => {
    builder
        .registerComponent(BaseHealth)
        .registerComponent(Time)
        .registerComponent(MatchState)
        .registerEvent(PauseRequested)
        .registerSystem(updatePause);
};
