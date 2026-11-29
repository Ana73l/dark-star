import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { applyStatus } from './apply-status.system';
import { Burn, Poison, Slow } from './components';
import { tickStatus } from './tick-status.system';

export const StatusPlugin = (worldBuilder: WorldBuilder<WorldContext>): void => {
	worldBuilder.registerComponent(Slow);
	worldBuilder.registerComponent(Poison);
	worldBuilder.registerComponent(Burn);
	worldBuilder.registerSystem(applyStatus);
	worldBuilder.registerSystem(tickStatus);
};
