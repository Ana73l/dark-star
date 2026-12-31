import { afterEach, expect, it, vi } from 'vitest';
import { Startup, assert, read, system, write } from '@dark-star/ecs';
import { ShadowSettings3 } from '@dark-star/render';

import createGame, { createShowcase } from '../src/bootstrap';
import { applyBrowserInput, BrowserControls, createHudInput } from '../src/browser/input';
import { selectPlacement } from '../src/building/select-placement.system';
import { campaign } from '../src/config/campaign';
import { stressTest } from '../src/config/stress';
import { MatchState } from '../src/core/match-state.component';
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

const createBrowser = async (preset = campaign) => {
	class Canvas extends EventTarget {
		classList = { contains: () => true };
		getBoundingClientRect() {
			return { left: 0, top: 0, width: 400, height: 200 };
		}
	}
	const canvas = new Canvas();
	const pause = new EventTarget();
	const sector = Object.assign(new EventTarget(), { value: '3' });
	vi.stubGlobal('window', new EventTarget());
	vi.stubGlobal('document', { querySelector: () => canvas });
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
	const controls = { canvas, pause, sector, build: new EventTarget(), upgrade: new EventTarget(), overview: new EventTarget() };
	const attachInput = createHudInput(controls as unknown as Parameters<typeof createHudInput>[0]);
	const world = await createShowcase({ preset }).builder
		.useThreads(1)
		.registerSystem(attachInput, Startup)
		.registerSystem(observe, ControlsPhase)
		.build();
	const input = world.resources.get(BrowserControls);
	const dispatch = (type: string, properties: object = {}) => {
		canvas.dispatchEvent(Object.assign(new Event(type), {
			pointerType: 'mouse', pointerId: 1, clientX: 100, clientY: 100,
			button: 0, buttons: type === 'pointerdown' ? 1 : 0
		}, properties));
	};

	const finger = (type: string, pointerId: number, clientX: number, clientY = 100) => {
		dispatch(type, { pointerType: 'touch', pointerId, clientX, clientY });
	};

	return { world, input, controls, dispatch, frames, scales, finger };
};

it('maps plugin input and HUD commands in capture order and clears interrupted gestures', async () => {
	const { world, input, controls, dispatch, frames } = await createBrowser();
	const { pause, sector } = controls;

	try {
		dispatch('pointerdown');
		dispatch('pointermove', { buttons: 1, clientX: 110, movementX: 10, movementY: 0 });
		sector.dispatchEvent(new Event('change'));
		dispatch('pointermove', { buttons: 1, clientX: 120, clientY: 105, movementX: 10, movementY: 5, shiftKey: true });
		dispatch('pointerup', { clientX: 120, clientY: 105 });
		dispatch('wheel', { deltaMode: 1, deltaX: 0, deltaY: 2 });
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(true);
		input.shadows = false;
		pause.dispatchEvent(new Event('click'));
		await world.tick();
		expect(frames[0]).toEqual([
			[CameraAction.Pan, 10, 0], [CameraAction.Sector, 3, 0],
			[CameraAction.Pan, 10, 5], [CameraAction.Zoom, 32, 0]
		]);
		expect(read(MatchState).resolve(world).paused).toBe(1);
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(false);

		input.shadows = true;

		dispatch('pointermove', { clientX: 400, movementX: 280, movementY: 0 });
		await world.tick();
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(true);
		expect(frames[1]).toEqual([[CameraAction.EdgeScroll, 1, 0]]);

		dispatch('pointerleave', { pointerType: 'mouse' });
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
	pause.dispatchEvent(new Event('click'));
	expect(input.pauseRequests).toBe(0);
});

it('interleaves short taps with mouse and menu commands without treating a drag as a purchase', async () => {
	const { world, controls, dispatch, finger, frames } = await createBrowser();
	await using game = world;
	finger('pointerdown', 5, 96);
	finger('pointerup', 5, 100);
	controls.overview.dispatchEvent(new Event('click'));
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
