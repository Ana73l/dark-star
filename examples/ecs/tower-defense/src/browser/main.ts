import { assert, read, World, write } from '@dark-star/ecs';

import { createWaveConfig, INITIAL_ENEMY_COUNT, populateBattlefield, populateTerrainAndCamera } from '../battlefield';
import createGame from '../bootstrap';
import { BuildGrid } from '../building/build-grid';
import { BaseHealth } from '../core/base-health.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { Gold } from '../economy/gold.component';
import { WaveConfig } from '../enemy-ai/wave-config.component';
import { present, RenderSurface } from '../renderer/presentation';
import { createWebGl2 } from '../renderer/webgl2';
import { createWebGpu } from '../renderer/webgpu';

import { bindHud, getHudControls } from './hud';
import { connectInput } from './input';

export {
    createWebGl2,
    createWebGpu,
    present,
    RenderSurface,
    BaseHealth,
    MatchState,
    MatchPhase,
    createWaveConfig,
    WaveConfig
};

const TICK_SECONDS = 1 / 64;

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
        assert(backendName === 'webgl2' || backendName === 'webgpu', 'Choose the WebGL2 or WebGPU backend');
        const backend = backendName === 'webgpu' ? await createWebGpu(canvas, profile) : createWebGl2(canvas, profile);
        const world = await createGame().build().catch((error: unknown) => {
            backend.dispose();
            throw error;
        });
        try {
            await world.execute(
                [World, write(WaveConfig), write(MatchState), write(BaseHealth), write(Gold), write(RenderSurface), read(BuildGrid)],
                (world, wave, match, base, gold, surface, grid) => {
                    surface.connect(canvas, backend, stress, grid.cells);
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
        const output = world.resources.get(RenderSurface);
        const hud = bindHud(world, controls, stress);
        const input = connectInput(controls, hud.selectedTower);
        let needsDraw = true;
        const resize = new ResizeObserver(() => {
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            const ratio = Math.min(window.devicePixelRatio, 1.5, 1920 / width, 1080 / height);
            canvas.width = Math.max(1, Math.round(width * ratio));
            canvas.height = Math.max(1, Math.round(height * ratio));
            needsDraw = true;
        });
        resize.observe(canvas);

        let animation = 0;
        let stopped = false;
        let previous = performance.now();
        let reportStart = previous;
        let pending = TICK_SECONDS;
        let frames = 0;
        let ticks = 0;
        let simulation = 0;
        let submission = 0;
        const stop = (): void => {
            if (!stopped) {
                stopped = true;
                cancelAnimationFrame(animation);
                resize.disconnect();
                void world.dispose();
            }
        };
        window.addEventListener('pagehide', (event) => {
            if (!event.persisted) {
                stop();
            }
        });

        const frame = async (now: number): Promise<void> => {
            try {
                if (input.pending) {
                    await input.flush(world);
                }

                pending = Math.min(2 * TICK_SECONDS, pending + Math.max(0, now - previous) / 1000);
                previous = now;
                const tickStart = performance.now();
                while (pending >= TICK_SECONDS && !stopped) {
                    await world.tick(TICK_SECONDS);
                    pending -= TICK_SECONDS;
                    ticks++;
                    needsDraw = true;
                }
                simulation += performance.now() - tickStart;
                if (stopped) {
                    return;
                }
                if (needsDraw) {
                    needsDraw = false;
                    await present(world);
                    submission += output.drawMilliseconds;
                    frames++;
                    hud.update();
                }
                if (now - reportStart >= 350) {
                    const fps = Math.round((frames * 1000) / (now - reportStart));
                    const core = world.threads.ecsCount;
                    const timing = ticks ? (simulation / ticks).toFixed(2) : '0.00';
                    const draw = frames ? (submission / frames).toFixed(2) : '0.00';
                    status.textContent = `${output.enemyCount.toLocaleString()} enemies · ${output.visibleEnemies.toLocaleString()} drawn · ${core || 1} ${core ? 'workers' : 'thread'}`;
                    const gpu = output.gpuMilliseconds;
                    metrics.textContent = `${backend.name} · ${fps} fps · ${timing} ms tick · ${draw} ms draw CPU${gpu === undefined ? '' : ` · ${gpu.toFixed(2)} ms GPU`}`;
                    reportStart = now;
                    frames = ticks = simulation = submission = 0;
                }
                animation = requestAnimationFrame(frame);
            } catch (error) {
                stop();
                status.textContent = error instanceof Error ? error.message : String(error);
            }
        };

        status.textContent = stress ? 'Stress test running' : 'Prepare the defenses';
        hud.update();
        animation = requestAnimationFrame(frame);
    } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
    }
};
