import { AssetStatus } from '@dark-star/assets';
import { Entity, Startup, assert, query, read, system, write } from '@dark-star/ecs';
import { RenderBackend } from '@dark-star/render';

import { seedBattlefield } from '../battlefield';
import { createShowcase } from '../bootstrap';
import { Enemy } from '../combat/enemy.tag';
import { Battlefield } from '../config/battlefield.resource';
import { campaign } from '../config/campaign';
import { MAX_ENEMIES, stressTest } from '../config/stress';
import { CreatureModels } from '../scene/creature-models.resource';
import { WaveLoad } from '../scene/wave-load.resource';

import { startFrameLoop } from './frame-loop';
import { bindHud, createHudUpdate, getHudControls } from './hud';
import { BrowserControls, createHudInput } from './input';

const enemies = query().with(Enemy).select(Entity);

/** Connects DOM input and animation timing to the ECS match and presentation. */
export const startShowcase = async (): Promise<void> => {
	const controls = getHudControls();
	const { canvas, backendChoice, shadows, mode, status, metrics } = controls;

	const url = new URL(location.href);
	const backendName = url.searchParams.get('renderer') ?? 'webgl2';
	const profile = url.searchParams.has('profile');
	const stress = url.searchParams.get('mode') === 'stress';

	backendChoice.value = backendName;
	const alternate = new URL(url);
	alternate.searchParams.delete('shadows');
	if (stress) {
		alternate.searchParams.delete('mode');
		alternate.searchParams.delete('enemies');
		mode.textContent = 'Play campaign';
	} else {
		alternate.searchParams.set('mode', 'stress');
	}
	mode.href = alternate.href;

	try {
		const preset = stress
			? stressTest(Number(url.searchParams.get('enemies') ?? MAX_ENEMIES))
			: campaign;
		assert(
			backendName === 'webgl2' || backendName === 'webgpu',
			'Choose the WebGL2 or WebGPU backend'
		);
		const backend = backendName === 'webgpu' ? RenderBackend.WebGPU : RenderBackend.WebGL2;
		const backendLabel = backend === RenderBackend.WebGPU ? 'WebGPU' : 'WebGL2';
		const { builder, renderer } = createShowcase({
			canvas, backend, profile, preset
		});
		const attachControls = system([write(BrowserControls), read(Battlefield)], (input, map) => {
			const { signal } = input.session;
			backendChoice.addEventListener('change', () => {
				url.searchParams.set('renderer', backendChoice.value);
				location.href = url.href;
			}, { signal });

			shadows.checked = url.searchParams.has('shadows')
				? url.searchParams.get('shadows') === 'on'
				: map.shadows.enabled;
			input.shadows = shadows.checked;
			shadows.addEventListener('change', () => {
				input.shadows = shadows.checked;
				url.searchParams.set('shadows', shadows.checked ? 'on' : 'off');
				history.replaceState(null, '', url.href);
			}, { signal });

			input.hud = controls;
			bindHud(controls, map, signal);

			input.resize = new ResizeObserver(() => {
				const width = canvas.clientWidth;
				const height = canvas.clientHeight;
				const ratio = Math.min(window.devicePixelRatio, 1.5, 1920 / width, 1080 / height);
				canvas.width = Math.max(1, Math.round(width * ratio));
				canvas.height = Math.max(1, Math.round(height * ratio));
			});
			input.resize.observe(canvas);
		})
			.after(seedBattlefield);

		const attachInput = createHudInput(controls)
			.after(attachControls);
		const paintHud = createHudUpdate()
			.after(attachControls);
		const world = await builder
			.registerSystem(attachControls, Startup)
			.registerSystem(attachInput, Startup)
			.registerSystem(paintHud, Startup)
			.build();

		const { signal } = world.resources.get(BrowserControls).session;
		const output = renderer.stats(world);
		const models = world.resources.get(CreatureModels);
		const load = world.resources.get(WaveLoad);
		const activeEnemies = enemies.resolve(world);
		let reportStart = 0;
		let frames = 0;
		let simulation = 0;
		let submission = 0;
		controls.restart.addEventListener('click', () => {
			if (load.status === AssetStatus.Failed) {
				load.status = AssetStatus.Unloaded;
			} else if (load.status === AssetStatus.Ready) {
				location.reload();
			}
		}, { signal });
		window.addEventListener('pagehide', (event) => {
			if (!event.persisted) {
				void world.dispose();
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
				if (now - reportStart >= 350) {
					let enemyCount = 0;
					for (const [count] of activeEnemies) {
						enemyCount += count;
					}
					let visibleEnemies = 0;
					for (const { asset } of models) {
						visibleEnemies += output.countInstances(asset);
					}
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
				await world.dispose();
				controls.menu.setAttribute('aria-expanded', 'true');
				status.textContent = error instanceof Error ? error.message : String(error);
			}
		};

		status.textContent = 'Starting battlefield';
		startFrameLoop(frame, signal);
	} catch (error) {
		controls.menu.setAttribute('aria-expanded', 'true');
		status.textContent = error instanceof Error ? error.message : String(error);
	}
};
