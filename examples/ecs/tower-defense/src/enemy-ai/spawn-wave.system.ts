import { Entity, EntityCommands, query, read, system, write } from '@dark-star/ecs';

import { Enemy } from '../combat/enemy.tag';
import { BaseHealth } from '../core/base-health.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { Time } from '../core/time.component';
import { updatePause } from '../core/update-pause.system';
import { MeshAsset } from '../renderer/mesh.component';

import { applyGoalDamage } from './apply-goal-damage.system';
import { WaveConfig } from './wave-config.component';
import { ENEMY_HEALTH, EnemyShape } from './enemy';
import { CAMPAIGN_LANES, ENEMY_SPEED, getPath, PATH_COUNT } from './path-data';
import { NEXT_WAVE_DELAY, WAVES } from './waves';

const enemies = query().with(Enemy).select(Entity);

export const spawnWave = system(
	[write(WaveConfig), write(MatchState), read(Time), read(BaseHealth), EntityCommands, enemies],
	(config, match, time, base, commands, activeEnemies) => {
		if (match.paused || match.phase === MatchPhase.Victory || match.phase === MatchPhase.Defeat) {
			return;
		}
		if (base.current === 0 && match.phase !== MatchPhase.Stress) {
			match.phase = MatchPhase.Defeat;
			return;
		}
		if (match.phase === MatchPhase.Preparation) {
			config.countdown = Math.max(0, config.countdown - time.deltaSeconds);
			if (config.countdown > 0) {
				return;
			}
			const wave = WAVES[config.waveId++];
			config.remaining = wave.count;
			config.spawnRate = wave.rate;
			config.nextPath = 0;
			config.spawnAccumulator = 1 / wave.rate;
			match.phase = MatchPhase.Assault;
		}

		const stress = match.phase === MatchPhase.Stress;
		if (!stress && config.remaining === 0) {
			for (const [count] of activeEnemies) {
				if (count > 0) {
					return;
				}
			}
			if (config.waveId === WAVES.length) {
				match.phase = MatchPhase.Victory;
			} else {
				config.countdown = NEXT_WAVE_DELAY;
				match.phase = MatchPhase.Preparation;
			}
			return;
		}

		const elapsed = config.spawnAccumulator + time.deltaSeconds;
		const available = Math.floor(elapsed * config.spawnRate);
		const count = stress ? available : Math.min(config.remaining, available);
		config.spawnAccumulator = elapsed - count / config.spawnRate;
		if (count === 0) {
			return;
		}

		const wave = WAVES[config.waveId - 1];
		const lanes = stress ? PATH_COUNT : wave.lanes;
		const first = config.nextPath;
		const maxHealth = stress ? ENEMY_HEALTH : wave.health;
		const moveSpeed = stress ? ENEMY_SPEED : wave.speed;
		config.nextPath = (first + count) % lanes;
		if (!stress) {
			config.remaining -= count;
		}
		commands.spawn(count, EnemyShape, (
			position, rotation, movement, velocity, speed, health, armor, reward, path, progress, waypoint, mesh, material, index
		) => {
			const offset = (first + index) % lanes;
			const lane = stress ? offset : PATH_COUNT + Math.floor((CAMPAIGN_LANES - lanes) / 2) + offset;
			const { waypoints } = getPath(lane);
			const [from, to] = waypoints;
			position.x = movement.x = from.x;
			position.y = movement.y = from.y;
			position.z = movement.z = from.z;
			rotation.x = to.rotation.x;
			rotation.y = to.rotation.y;
			rotation.z = to.rotation.z;
			rotation.w = to.rotation.w;
			velocity.x = velocity.y = velocity.z = 0;
			speed.value = moveSpeed;
			health.current = health.max = maxHealth;
			armor.value = 0;
			reward.value = stress ? 2 : 9;
			path.value = lane;
			progress.value = 0;
			waypoint.value = 1;
			mesh.asset = MeshAsset.Enemy;
			material.red = material.green = material.blue = 1;
		});
	}
).after(applyGoalDamage, updatePause);
