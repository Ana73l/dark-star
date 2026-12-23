import { Entity, World, assert, query, read, write } from '@dark-star/ecs';
import { RenderBackend } from '@dark-star/render';

import {
	createWaveConfig,
	INITIAL_ENEMY_COUNT,
	populateBattlefield,
	populateTerrainAndCamera
} from '../battlefield';
import { createShowcase } from '../bootstrap';
import { Enemy } from '../combat/enemy.tag';
import { BaseHealth } from '../core/base-health.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { Gold } from '../economy/gold.component';
import { WaveConfig } from '../enemy-ai/wave-config.component';
import { loadBattlefieldMeshes } from '../scene/battlefield-assets';
import { BattlefieldMeshes } from '../scene/battlefield-meshes.singleton';

import { startFrameLoop } from './frame-loop';
import { bindHud, getHudControls } from './hud';
import { connectHudInput } from './input';

const enemies = query().with(Enemy).select(Entity);

/** Connects DOM input and animation timing to the ECS match and presentation. */
export const startShowcase = async (): Promise<void> => {
	const controls = getHudControls();
	const { canvas, backendChoice, mode, status, metrics } = controls;

	const url = new URL(location.href);
	const backendName = url.searchParams.get('renderer') ?? 'webgl2';
	const profile = url.searchParams.has('profile');
	const stress = url.searchParams.get('mode') === 'stress';
	const enemyCount = Number(url.searchParams.get('enemies') ?? INITIAL_ENEMY_COUNT);
	backendChoice.value = backendName;
	backendChoice.addEventListener('change', () => {
		url.searchParams.set('renderer', backendChoice.value);
		location.href = url.href;
	});
	const alternate = new URL(url);
	if (stress) {
		alternate.searchParams.delete('mode');
		alternate.searchParams.delete('enemies');
		mode.textContent = 'Play campaign';
	} else {
		alternate.searchParams.set('mode', 'stress');
	}
	mode.href = alternate.href;

	try {
		assert(
			Number.isInteger(enemyCount) && enemyCount >= 1 && enemyCount <= INITIAL_ENEMY_COUNT,
			'Choose 1 to 200,000 enemies'
		);
		assert(
			backendName === 'webgl2' || backendName === 'webgpu',
			'Choose the WebGL2 or WebGPU backend'
		);
		const backend = backendName === 'webgpu' ? RenderBackend.WebGPU : RenderBackend.WebGL2;
		const backendLabel = backend === RenderBackend.WebGPU ? 'WebGPU' : 'WebGL2';
		const { builder, renderer } = createShowcase({ canvas, backend, profile });
		const world = await builder.build();
		try {
			await loadBattlefieldMeshes(world, stress);
			await world.execute(
				[World, write(WaveConfig), write(MatchState), write(BaseHealth), write(Gold)],
				(world, wave, match, base, gold) => {
					populateTerrainAndCamera(world, stress);
					if (stress) {
						Object.assign(wave, createWaveConfig(enemyCount));
						match.phase = MatchPhase.Stress;
						base.current = base.max = 200_000;
						gold.value = 1200;
						populateBattlefield(world, enemyCount);
					}
				}
			);
		} catch (error) {
			await world.dispose();
			throw error;
		}
		const output = renderer.stats(world);
		const meshes = read(BattlefieldMeshes).resolve(world);
		const activeEnemies = enemies.resolve(world);
		const hud = bindHud(world, controls, stress);
		const disconnectHudInput = connectHudInput(world, controls, hud.selectedTower);
		const resize = new ResizeObserver(() => {
			const width = canvas.clientWidth;
			const height = canvas.clientHeight;
			const ratio = Math.min(window.devicePixelRatio, 1.5, 1920 / width, 1080 / height);
			canvas.width = Math.max(1, Math.round(width * ratio));
			canvas.height = Math.max(1, Math.round(height * ratio));
		});
		resize.observe(canvas);

		const session = new AbortController();
		const { signal } = session;
		let reportStart = 0;
		let frames = 0;
		let simulation = 0;
		let submission = 0;
		const stop = (): void => {
			if (!signal.aborted) {
				session.abort();
				resize.disconnect();
				disconnectHudInput();
				void world.dispose();
			}
		};
		window.addEventListener('pagehide', (event) => {
			if (!event.persisted) {
				stop();
			}
		}, { signal });

		const frame = async (now: number, deltaSeconds: number): Promise<void> => {
			try {
				if (deltaSeconds === 0) {
					reportStart = now;
					frames = simulation = submission = 0;
				}
				const tickStart = performance.now();
				await world.tick(deltaSeconds);
				if (signal.aborted) {
					return;
				}
				simulation += performance.now() - tickStart - output.cpuMilliseconds;
				submission += output.cpuMilliseconds;
				frames++;
				hud.update();
				if (now - reportStart >= 350) {
					let enemyCount = 0;
					for (const [count] of activeEnemies) {
						enemyCount += count;
					}
					const visibleEnemies =
						output.countInstances(meshes.enemy) +
						output.countInstances(meshes.distantEnemy);
					const fps = Math.round((frames * 1000) / (now - reportStart));
					const core = world.threads.ecsCount;
					const timing = (simulation / frames).toFixed(2);
					const draw = (submission / frames).toFixed(2);
					status.textContent = `${enemyCount.toLocaleString()} enemies · ${visibleEnemies.toLocaleString()} drawn · ${core || 1} ${core ? 'workers' : 'thread'}`;
					const gpu = output.gpuMilliseconds;
					metrics.textContent = `${backendLabel} · ${fps} fps · ${timing} ms tick · ${draw} ms draw CPU${gpu === undefined ? '' : ` · ${gpu.toFixed(2)} ms GPU`}`;
					reportStart = now;
					frames = simulation = submission = 0;
				}
			} catch (error) {
				stop();
				status.textContent = error instanceof Error ? error.message : String(error);
			}
		};

		status.textContent = stress ? 'Stress test running' : 'Prepare the defenses';
		hud.update();
		startFrameLoop(frame, signal);
	} catch (error) {
		status.textContent = error instanceof Error ? error.message : String(error);
	}
};
