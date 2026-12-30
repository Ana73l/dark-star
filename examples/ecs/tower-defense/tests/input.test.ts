import { expect, it, vi } from 'vitest';
import { Startup, assert, read, system, write } from '@dark-star/ecs';
import { ShadowSettings3 } from '@dark-star/render';

import createGame from '../src/bootstrap';
import { applyBrowserInput, BrowserControls, createHudInput } from '../src/browser/input';
import { selectPlacement } from '../src/building/select-placement.system';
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

it('maps plugin input and HUD commands in capture order and clears interrupted gestures', async () => {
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
	const observe = system([read(CameraInput)], (events) => {
		const frame: number[][] = [];
		for (const [count, { action, x, y }] of events) {
			for (let row = 0; row < count; row++) {
				frame.push([action[row], x[row], y[row]]);
			}
		}
		frames.push(frame);
	})
		.after(applyBrowserInput)
		.before(selectPlacement, controlCamera);
	const controls = { canvas, pause, sector, build: new EventTarget(), upgrade: new EventTarget(), overview: new EventTarget() };
	const attachInput = createHudInput(controls as unknown as Parameters<typeof createHudInput>[0]);
	const world = await createGame()
		.useThreads(1)
		.registerSystem(attachInput, Startup)
		.registerSystem(observe, ControlsPhase)
		.build();
	const input = world.resources.get(BrowserControls);
	const dispatch = (type: string, properties: object = {}) => {
		canvas.dispatchEvent(Object.assign(new Event(type), { clientX: 100, clientY: 100, button: 0 }, properties));
	};

	try {
		dispatch('mousedown');
		dispatch('mousemove', { clientX: 110, movementX: 10, movementY: 0 });
		sector.dispatchEvent(new Event('change'));
		dispatch('mousemove', { clientX: 120, clientY: 105, movementX: 10, movementY: 5, shiftKey: true });
		dispatch('mouseup', { clientX: 120, clientY: 105 });
		dispatch('wheel', { deltaMode: 1, deltaX: 0, deltaY: 2 });
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(true);
		input.shadows = false;
		pause.dispatchEvent(new Event('click'));
		await world.tick();
		expect(frames[0]).toEqual([
			[CameraAction.Orbit, 10, 0], [CameraAction.Sector, 3, 0],
			[CameraAction.Pan, 10, 5], [CameraAction.Zoom, 32, 0]
		]);
		expect(read(MatchState).resolve(world).paused).toBe(1);
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(false);

		input.shadows = true;

		dispatch('mousemove', { clientX: 400, movementX: 280, movementY: 0 });
		await world.tick();
		expect(read(ShadowSettings3).resolve(world).enabled).toBe(true);
		expect(frames[1]).toEqual([[CameraAction.EdgeScroll, 1, 0]]);

		dispatch('pointerleave', { pointerType: 'mouse' });
		await world.tick();
		expect(frames[2]).toEqual([[CameraAction.EdgeScroll, 0, 0], [CameraAction.Leave, 0, 0]]);

		dispatch('mousedown');
		dispatch('pointercancel', { pointerType: 'mouse' });
		dispatch('mouseup');
		await world.tick();
		expect(frames[3]).toEqual([[CameraAction.Leave, 0, 0]]);

		dispatch('mousedown');
		dispatch('mouseup', { clientX: 104, clientY: 103 });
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
