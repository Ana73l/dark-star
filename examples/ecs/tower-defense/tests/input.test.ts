import { afterEach, expect, it, vi } from 'vitest';
import { Startup, assert, read, system, write } from '@dark-star/ecs';
import { ShadowSettings3 } from '@dark-star/render';

import createGame, { createShowcase } from '../src/bootstrap';
import { applyBrowserInput, BrowserControls, queueCameraAction } from '../src/browser/input';
import { BuildResult } from '../src/building/build-result.component';
import { selectPlacement } from '../src/building/select-placement.system';
import { campaign } from '../src/config/campaign';
import { stressTest } from '../src/config/stress';
import { MatchState } from '../src/core/match-state.component';
import { PauseRequested } from '../src/core/pause-requested.event';
import { ControlsPhase } from '../src/phases';
import { CameraAction, CameraInput } from '../src/scene/camera-input.event';
import { controlCamera } from '../src/scene/camera.system';

import './local-models';

it('releases browser bindings if startup fails before the frame loop starts', async () => {
	const abort = vi.fn();
	const disconnect = vi.fn();
	const failStartup = system([write(BrowserControls)], (input) => {
		input.session.signal.addEventListener('abort', abort);
		input.resize = { disconnect, observe: vi.fn(), unobserve: vi.fn() };
		assert(false, 'Failed to attach controls');
	});

	const builder = createGame()
		.useThreads(1)
		.registerSystem(failStartup, Startup);
	await expect(builder.build()).rejects.toThrow('Failed to attach controls');
	expect(abort).toHaveBeenCalledOnce();
	expect(disconnect).toHaveBeenCalledOnce();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const createBrowser = async (preset = campaign, hudHeight = 0) => {
	class Canvas extends EventTarget {
		getBoundingClientRect() {
			return { left: 0, top: hudHeight, width: 400, height: 200 };
		}
	}
	const canvas = new Canvas();
	vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 400, innerHeight: 200 + 2 * hudHeight }));
	vi.stubGlobal('document', {
		documentElement: new EventTarget(),
		querySelector: (selector: string) => selector === 'canvas' ? canvas : null
	});
	vi.stubGlobal('HTMLElement', Canvas);
	vi.stubGlobal('WheelEvent', { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 });

	const frames: number[][][] = [];
	const scales: number[] = [];
	const observe = system([read(CameraInput)], (events) => {
		const frame: number[][] = [];
		for (const [count, { action, x, y, scale }] of events) {
			for (let row = 0; row < count; row++) {
				frame.push([action[row], x[row], y[row]]);
				if (action[row] === CameraAction.Pan) {
					scales.push(scale[row]);
				}
			}
		}
		frames.push(frame);
	})
		.after(applyBrowserInput)
		.before(selectPlacement, controlCamera);
	const world = await createShowcase({ preset }).builder
		.useThreads(1)
		.registerSystem(observe, ControlsPhase)
		.build();
	const input = world.resources.get(BrowserControls);
	input.attach(canvas as unknown as HTMLCanvasElement, preset.camera.edgeScroll);
	const dispatch = (type: string, properties: object = {}, target: EventTarget = canvas) => {
		const event = Object.assign(new Event(type), {
			pointerType: 'mouse', pointerId: 1, clientX: 100, clientY: 100,
			button: 0, buttons: type === 'pointerdown' ? 1 : 0
		}, properties);
		target.dispatchEvent(event);
		// Node's EventTarget has no parent tree. Relay bubbling events to the window.
		if (target !== window && type !== 'pointerleave') {
			window.dispatchEvent(event);
		}
	};

	const finger = (type: string, pointerId: number, clientX: number, clientY = 100) => {
		dispatch(type, { pointerType: 'touch', pointerId, clientX, clientY });
	};

	return { world, input, dispatch, frames, scales, finger };
};

it('maps plugin input and HUD commands in capture order and clears interrupted gestures', async () => {
	const { world, input, dispatch, frames } = await createBrowser();

	try {
		dispatch('pointerdown');
		dispatch('pointermove', { buttons: 1, clientX: 110, movementX: 10, movementY: 0 });
		queueCameraAction(world, CameraAction.Sector, 3);
		dispatch('pointermove', { buttons: 1, clientX: 120, clientY: 105, movementX: 10, movementY: 5, shiftKey: true });
		dispatch('pointerup', { clientX: 120, clientY: 105 });
		dispatch('wheel', { deltaMode: 1, deltaX: 0, deltaY: 2 });
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(true);
		input.shadows = false;
		await world.execute([PauseRequested], stream => stream.emit({ toggle: 1 }));
		await world.tick();
		expect(frames[0]).toEqual([
			[CameraAction.Pan, 10, 0], [CameraAction.Sector, 3, 0],
			[CameraAction.Pan, 10, 5], [CameraAction.Zoom, 32, 0]
		]);
		expect(read(MatchState).resolve(world).paused).toBe(1);
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(false);

		input.shadows = true;
		write(BuildResult).resolve(world).mode = 1;

		dispatch('pointermove', { clientX: 400, movementX: 280, movementY: 0 });
		await world.tick();
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(true);
		expect(frames[1]).toEqual([[CameraAction.EdgeScroll, 1, 0]]);

		dispatch('pointerleave', { pointerType: 'mouse' });
		dispatch('pointerleave', {}, document.documentElement);
		await world.tick();
		expect(frames[2]).toEqual([[CameraAction.EdgeScroll, 0, 0], [CameraAction.Leave, 0, 0]]);

		dispatch('pointerdown');
		dispatch('pointercancel', { pointerType: 'mouse' });
		dispatch('pointerup');
		await world.tick();
		expect(frames[3]).toEqual([[CameraAction.Leave, 0, 0]]);

		dispatch('pointerdown');
		dispatch('pointerup', { clientX: 104, clientY: 103 });
		await world.tick();
		expect(frames[4]).toEqual([[CameraAction.Click, Math.fround(-0.48), Math.fround(-0.03)]]);
		await world.tick();
		expect(frames[5]).toEqual([]);
	} finally {
		await world.dispose();
	}

	expect(input.session.signal.aborted).toBe(true);
	expect(input.canvas).toBeUndefined();
});

it('scrolls over both HUD bars at the window edges and stops when the mouse leaves the game', async () => {
	const { world, dispatch, frames } = await createBrowser(campaign, 50);
	await using game = world;
	const hud = new EventTarget();

	// The battlefield occupies y = 50..250 within a 300-pixel-high window.
	dispatch('pointermove', { clientY: 51 });
	dispatch('pointerleave', { clientY: 49 });
	dispatch('pointermove', { clientY: 49 }, hud);
	await game.tick();
	expect(frames[0]).toEqual([]);

	dispatch('pointermove', { clientY: 0 }, hud);
	await game.tick();
	expect(frames[1]).toEqual([[CameraAction.EdgeScroll, 0, -1]]);
	await game.tick();
	expect(frames[2]).toEqual([]);

	dispatch('pointermove', { clientX: 0, clientY: 287 }, hud);
	await game.tick();
	expect(frames[3]).toEqual([[CameraAction.EdgeScroll, -1, 0.5]]);
	dispatch('pointerleave', {}, document.documentElement);
	await game.tick();
	expect(frames[4]).toEqual([[CameraAction.EdgeScroll, 0, 0]]);
});

it('keeps HUD clicks and touch input separate from battlefield gestures and edge scrolling', async () => {
	const { world, dispatch, frames } = await createBrowser(campaign, 50);
	await using game = world;
	const hud = new EventTarget();
	dispatch('pointermove', { clientY: 0 }, hud);
	await game.tick();
	dispatch('pointerdown', { clientY: 0 }, hud);
	dispatch('pointermove', { clientY: 1, buttons: 1 }, hud);
	dispatch('pointerup', { clientY: 1 }, hud);
	dispatch('wheel', { clientY: 1, deltaY: 100 }, hud);
	await game.tick();
	expect(frames[1]).toEqual([[CameraAction.EdgeScroll, 0, 0]]);

	dispatch('pointermove', { pointerType: 'touch', clientY: 299 }, hud);
	await game.tick();
	expect(frames[2]).toEqual([]);
	dispatch('pointermove', { clientY: 300 }, hud);
	await game.tick();
	expect(frames[3]).toEqual([[CameraAction.EdgeScroll, 0, 1]]);
	window.dispatchEvent(new Event('blur'));
	await game.tick();
	expect(frames[4]).toEqual([[CameraAction.EdgeScroll, 0, 0]]);
});

it('interleaves short taps with mouse and menu commands without treating a drag as a purchase', async () => {
	const { world, dispatch, finger, frames } = await createBrowser();
	await using game = world;
	finger('pointerdown', 5, 96);
	finger('pointerup', 5, 100);
	queueCameraAction(game, CameraAction.Overview);
	dispatch('wheel', { deltaMode: 0, deltaX: 0, deltaY: 5 });
	await game.tick();
	expect(frames[0]).toEqual([
		[CameraAction.Click, -0.5, 0],
		[CameraAction.Overview, 0, 0],
		[CameraAction.Zoom, 5, 0]
	]);

	finger('pointerdown', 6, 100);
	finger('pointermove', 6, 120);
	finger('pointermove', 6, 100);
	finger('pointerup', 6, 100);
	finger('pointerdown', 7, 100);
	finger('pointercancel', 7, 100);
	await game.tick();
	expect(frames[1]).toEqual([[CameraAction.Pan, 20, 0], [CameraAction.Pan, -20, 0]]);
});

it('combines both fingers into one anchored pinch per tick and ignores the remaining finger', async () => {
	const { world, frames, scales, finger } = await createBrowser();
	await using game = world;
	finger('pointerdown', 5, 150);
	finger('pointerdown', 9, 250);
	finger('pointermove', 9, 310, 110);
	finger('pointermove', 5, 110, 110);
	await game.tick();
	expect(frames[0]).toEqual([[CameraAction.Pan, 10, 10]]);
	expect(scales).toEqual([0.5]);

	finger('pointermove', 5, 120, 110);
	finger('pointermove', 9, 320, 110);
	finger('pointerup', 5, 120, 110);
	finger('pointermove', 9, 260);
	finger('pointerup', 9, 260);
	await game.tick();
	expect(frames[1]).toEqual([[CameraAction.Pan, 10, 0]]);
	expect(scales).toEqual([0.5, 1]);

	finger('pointerdown', 5, 100);
	finger('pointerdown', 9, 200);
	finger('pointerdown', 1, 300);
	finger('pointerup', 1, 300);
	finger('pointermove', 5, 120);
	finger('pointerup', 9, 200);
	finger('pointerup', 5, 120);
	finger('pointerdown', 5, 200);
	finger('pointerup', 5, 200);
	await game.tick();
	expect(frames[2]).toEqual([[CameraAction.Click, 0, 0]]);
});

it('orbits with one finger and pans with two when the preset allows rotation', async () => {
	const { world, frames, finger } = await createBrowser(stressTest(1));
	await using game = world;
	finger('pointerdown', 2, 100);
	finger('pointermove', 2, 130);
	finger('pointerdown', 3, 210);
	finger('pointermove', 2, 135);
	finger('pointermove', 3, 215);
	finger('pointerup', 2, 135);
	finger('pointerup', 3, 215);
	await game.tick();
	expect(frames[0]).toEqual([[CameraAction.Orbit, 30, 0], [CameraAction.Pan, 5, 0]]);
});
