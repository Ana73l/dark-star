import { afterEach, expect, it, vi } from 'vitest';
import { read, system } from '@dark-star/ecs';

import createGame from '../src/bootstrap';
import { applyBrowserInput, connectHudInput } from '../src/browser/input';
import { selectPlacement } from '../src/building/select-placement.system';
import { MatchState } from '../src/core/match-state.component';
import { CameraAction, CameraInput } from '../src/renderer/camera-input.event';
import { controlCamera } from '../src/renderer/camera.system';

afterEach(() => vi.unstubAllGlobals());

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
	await using world = await createGame().useThreads(1).registerSystem(observe).build();
	const controls = { canvas, pause, sector, build: new EventTarget(), upgrade: new EventTarget(), overview: new EventTarget() };
	const disconnect = connectHudInput(world, controls as unknown as Parameters<typeof connectHudInput>[1], () => 0n);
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
		pause.dispatchEvent(new Event('click'));
		await world.tick();
		expect(frames[0]).toEqual([
			[CameraAction.Orbit, 10, 0], [CameraAction.Sector, 3, 0],
			[CameraAction.Pan, 10, 5], [CameraAction.Zoom, 32, 0]
		]);
		expect(read(MatchState).resolve(world).paused).toBe(1);

		dispatch('mousemove', { clientX: 400, movementX: 280, movementY: 0 });
		await world.tick();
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
		disconnect();
	}
});
