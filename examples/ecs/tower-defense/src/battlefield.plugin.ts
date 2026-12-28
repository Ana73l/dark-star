import { plugin } from '@dark-star/ecs';

import type { BattlefieldPreset } from './config/battlefield';
import { Battlefield } from './config/battlefield.resource';
import { BaseHealth } from './core/base-health.component';
import { MatchPhase, MatchState } from './core/match-state.component';
import { Gold } from './economy/gold.component';
import { WaveState } from './enemy-ai/wave-state.component';

/** Initialize the live state once, before startup systems load models and place entities. */
export const BattlefieldPlugin = (preset: BattlefieldPreset) =>
	plugin((builder) => {
		const { baseHealth, startingGold, waves } = preset;
		const first = waves[0];

		builder
			.registerResource(Battlefield, () => preset)
			.registerComponent(BaseHealth, { current: baseHealth, max: baseHealth })
			.registerComponent(Gold, { value: startingGold })
			.registerComponent(MatchState, {
				phase: first.delay > 0 ? MatchPhase.Preparation : MatchPhase.Assault,
				paused: 0
			})
			.registerComponent(WaveState, {
				index: 0,
				remaining: first.count,
				countdown: first.delay,
				spawned: 0,
				spawnAccumulator: 0
			});
	});
