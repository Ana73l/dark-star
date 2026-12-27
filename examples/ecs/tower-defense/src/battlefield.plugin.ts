import { plugin } from '@dark-star/ecs';

import { BaseHealth } from './core/base-health.component';
import { MatchPhase, MatchState } from './core/match-state.component';
import { Gold } from './economy/gold.component';
import { WaveConfig } from './enemy-ai/wave-config.component';

import { createWaveConfig } from './battlefield';

const CAMPAIGN_HEALTH = 16;
const STRESS_HEALTH = 200_000;
const CAMPAIGN_GOLD = 525;
const STRESS_GOLD = 1200;

/** Set the initial match state before any startup system reads the selected preset. */
export const BattlefieldPlugin = (stressEnemies: number) =>
	plugin((builder) => {
		const stress = stressEnemies > 0;
		const health = stress ? STRESS_HEALTH : CAMPAIGN_HEALTH;

		builder
			.registerComponent(BaseHealth, { current: health, max: health })
			.registerComponent(Gold, { value: stress ? STRESS_GOLD : CAMPAIGN_GOLD })
			.registerComponent(MatchState, {
				phase: stress ? MatchPhase.Stress : MatchPhase.Preparation,
				paused: 0
			})
			.registerComponent(WaveConfig, createWaveConfig(stressEnemies));
	});
