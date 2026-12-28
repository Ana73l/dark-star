import { plugin } from '@dark-star/ecs';

import { Reward } from './reward.component';
import { grantReward } from './grant-reward.system';

export const EconomyPlugin = plugin((builder) => {
	builder
		.registerComponent(Reward)
		.registerSystem(grantReward);
});
