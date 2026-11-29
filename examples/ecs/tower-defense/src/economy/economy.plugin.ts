import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { Gold } from './gold.component';
import { Reward } from './reward.component';
import { grantReward } from './grant-reward.system';

export const EconomyPlugin = (builder: WorldBuilder<WorldContext>): void => {
	builder.registerComponent(Gold).registerComponent(Reward).registerSystem(grantReward);
};
