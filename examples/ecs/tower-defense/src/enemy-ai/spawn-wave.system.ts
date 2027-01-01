import { AssetStatus } from '@dark-star/assets';
import { Entity, EntityCommands, Time, query, read, system, write } from '@dark-star/ecs';

import { Enemy } from '../combat/enemy.tag';
import { Battlefield } from '../config/battlefield.resource';
import { BaseHealth } from '../core/base-health.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { BossPrefab, EnemyPrefab, enemyFields, setEnemyModel, type InitializeEnemy } from '../prefabs/enemy.prefab';
import { CreatureModels } from '../scene/creature-models.resource';
import { WaveLoad } from '../scene/wave-load.resource';

import { applyGoalDamage } from './apply-goal-damage.system';
import { getPath } from './path-data';
import { WaveState } from './wave-state.component';

const enemies = query().with(Enemy).select(Entity);

/**
 * Advance the wave clock once per tick and distribute each batch across its assigned lanes.
 * The next countdown starts only after the last enemy leaves the battlefield.
 */
export const spawnWave = system(
	[
		read(Battlefield),
		write(WaveState),
		write(MatchState),
		read(Time),
		read(BaseHealth),
		EntityCommands,
		enemies,
		read(CreatureModels),
		read(WaveLoad)
	],
	(battlefield, state, match, time, base, commands, activeEnemies, models, load) => {
		if (!simulating(match)) {
			return;
		}
		if (base.current === 0 && battlefield.loseOnBreach) {
			match.phase = MatchPhase.Defeat;
			return;
		}

		const wave = battlefield.waves[state.index];
		if (match.phase === MatchPhase.Preparation) {
			state.countdown = Math.max(0, state.countdown - time.deltaSeconds);
			if (state.countdown > 0 || load.status !== AssetStatus.Ready) {
				return;
			}
			// Time waiting for models never builds up a backlog of spawns.
			state.spawnAccumulator = 1;
			match.phase = MatchPhase.Assault;
		}

		if (state.remaining === 0) {
			for (const [count] of activeEnemies) {
				if (count > 0) {
					return;
				}
			}

			const next = battlefield.waves[state.index + 1];
			if (!next) {
				match.phase = MatchPhase.Victory;
				return;
			}

			state.index++;
			state.remaining = next.count;
			state.countdown = next.delay;
			state.spawned = 0;
			state.spawnAccumulator = 0;
			match.phase = MatchPhase.Preparation;
			return;
		}

		const available = state.spawnAccumulator + time.deltaSeconds * wave.rate;
		const count = Math.min(state.remaining, Math.floor(available));
		state.spawnAccumulator = available - count;
		if (count === 0) {
			return;
		}

		const first = state.spawned;
		state.spawned += count;
		state.remaining -= count;
		const initialize: InitializeEnemy = (
			position, rotation, speed, health, reward, path, progress, waypoint, mesh, animation, index
		) => {
			const lane = wave.firstPath + (first + index) % wave.lanes;
			const [from, to] = getPath(lane).waypoints;
			position.x = from.x;
			position.y = from.y;
			position.z = from.z;
			rotation.x = to.rotation.x;
			rotation.y = to.rotation.y;
			rotation.z = to.rotation.z;
			rotation.w = to.rotation.w;
			speed.value = wave.speed;
			health.current = health.max = wave.health;
			reward.value = wave.reward;
			path.value = lane;
			progress.value = 0;
			waypoint.value = 1;
			setEnemyModel(mesh, animation, models, wave, first + index);
		};

		if (wave.boss) {
			commands.spawn(count, BossPrefab, enemyFields, initialize);
		} else {
			commands.spawn(count, EnemyPrefab, enemyFields, initialize);
		}
	}
)
	.after(applyGoalDamage);
