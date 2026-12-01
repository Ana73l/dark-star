import type { WorldBuilder, WorldContext } from '@dark-star/ecs';

import { BaseHealth } from './core/base-health.component';
import { MatchPhase, MatchState } from './core/match-state.component';
import { Time } from './core/time.component';
import { Gold } from './economy/gold.component';
import { WaveConfig } from './enemy-ai/wave-config.component';
import { FIRST_WAVE_DELAY } from './enemy-ai/waves';

/** Registers the initial singleton values for the campaign. */
export const BattlefieldPlugin = (builder: WorldBuilder<WorldContext>): void => {
	builder
		.registerComponent(Time, { deltaSeconds: 1 / 64 })
		.registerComponent(BaseHealth, { current: 16, max: 16 })
		.registerComponent(Gold, { value: 525 })
		.registerComponent(MatchState, { phase: MatchPhase.Preparation, paused: 0 })
		.registerComponent(WaveConfig, { countdown: FIRST_WAVE_DELAY });
};
