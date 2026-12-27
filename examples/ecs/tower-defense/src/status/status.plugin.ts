import { plugin } from '@dark-star/ecs';

import { applyStatus } from './apply-status.system';
import { Burn } from './burn.component';
import { Poison } from './poison.component';
import { Slow } from './slow.component';
import { tickStatus } from './tick-status.system';

export const StatusPlugin = plugin((worldBuilder) => {
	worldBuilder
		.registerComponent(Slow)
		.registerComponent(Poison)
		.registerComponent(Burn)
		.registerSystem(applyStatus)
		.registerSystem(tickStatus);
});
