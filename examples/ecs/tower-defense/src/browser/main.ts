import { assert, type World } from '@dark-star/ecs';
import { RenderBackend, type RenderPlugin } from '@dark-star/render';

import { createShowcase } from '../bootstrap';
import { campaign } from '../config/campaign';
import { MAX_ENEMIES, stressTest } from '../config/stress';
import { CreatureModels } from '../scene/creature-models.resource';
import { mountHud, showError } from '../ui/hud';

import { startFrameLoop } from './frame-loop';
import { BrowserControls } from './input';

const REPORT_INTERVAL_MS = 350;
const MAX_PIXEL_RATIO = 1.5;
const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1080;

/** Measure the playable area after the command panels have taken their share of the viewport. */
const observeCanvas = (canvas: HTMLCanvasElement): ResizeObserver => {
    const resize = () => {
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const ratio = Math.min(
            window.devicePixelRatio,
            MAX_PIXEL_RATIO,
            MAX_WIDTH / width,
            MAX_HEIGHT / height
        );
        canvas.width = Math.max(1, Math.round(width * ratio));
        canvas.height = Math.max(1, Math.round(height * ratio));
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    return observer;
};

/** Keep the simulation clock independent of the slower HUD performance readout. */
const runBattlefield = (
    world: World,
    renderer: RenderPlugin,
    root: HTMLElement,
    canvas: HTMLCanvasElement
): void => {
    const input = world.resources.get(BrowserControls);
    const { signal } = input.session;
    const report = mountHud(root, world);
    input.resize = observeCanvas(canvas);
    const output = renderer.stats(world);
    const models = world.resources.get(CreatureModels);
    let reportStart = 0;
    let frames = 0;
    let simulation = 0;
    let submission = 0;

    startFrameLoop(async (now, deltaSeconds) => {
        try {
            if (deltaSeconds === 0) {
                reportStart = now;
                frames = simulation = submission = 0;
            }
            const start = performance.now();
            await world.tick(deltaSeconds);
            if (signal.aborted) {
                return;
            }
            simulation += performance.now() - start - output.cpuMilliseconds;
            submission += output.cpuMilliseconds;
            frames++;
            if (now - reportStart >= REPORT_INTERVAL_MS) {
                let drawn = 0;
                for (const { asset } of models) {
                    drawn += output.countInstances(asset);
                }
                report({
                    drawn,
                    fps: Math.round((frames * 1000) / (now - reportStart)),
                    tick: simulation / frames,
                    draw: submission / frames,
                    gpu: output.gpuMilliseconds
                });
                reportStart = now;
                frames = simulation = submission = 0;
            }
        } catch (error) {
            await world.dispose();
            showError(root, error);
        }
    }, signal);
};

/** Only the browser entry point mounts Solid. Workers use the same battlefield builder without a DOM. */
export const startShowcase = async (): Promise<void> => {
    const canvas = document.querySelector('canvas');
    const root = document.getElementById('ui');
    assert(canvas && root, 'The battlefield requires a canvas and a HUD root');

    const params = new URL(location.href).searchParams;
    const backend = params.get('renderer') ?? 'webgl2';
    const stress = params.get('mode') === 'stress';
    let world: World | undefined;
    try {
        const preset = stress ? stressTest(Number(params.get('enemies') ?? MAX_ENEMIES)) : campaign;
        assert(backend === 'webgl2' || backend === 'webgpu', 'Choose the WebGL2 or WebGPU backend');
        const { builder, renderer } = createShowcase({
            canvas,
            backend: backend === 'webgpu' ? RenderBackend.WebGPU : RenderBackend.WebGL2,
            profile: params.has('profile'),
            preset
        });
        world = await builder.build();
        const input = world.resources.get(BrowserControls);
        const { signal } = input.session;
        input.canvas = canvas;
        input.shadows = params.has('shadows')
            ? params.get('shadows') === 'on'
            : preset.shadows.enabled;
        window.addEventListener(
            'pagehide',
            (event) => {
                if (!event.persisted) {
                    void world?.dispose();
                }
            },
            { signal }
        );

        runBattlefield(world, renderer, root, canvas);
    } catch (error) {
        await world?.dispose();
        showError(root, error);
    }
};
