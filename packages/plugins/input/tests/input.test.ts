import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorld, read, system } from '@dark-star/ecs';

import {
	BrowserInput, BrowserKeyboard, BrowserMouse, Keyboard, KeyboardKey, Mouse, MouseButton,
	publishKeyboard, publishMouse
} from '../src';

let target: EventTarget;

function dispatch(type: string, properties: Record<string, string | number | boolean> = {}): void {
	target.dispatchEvent(Object.assign(new Event(type), properties));
}

beforeEach(() => {
	target = Object.assign(new EventTarget(), { innerWidth: 800, innerHeight: 600 });
	vi.stubGlobal('window', target);
	vi.stubGlobal('WheelEvent', { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 });
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('Browser input', () => {
	it('keeps quick taps and held keys while clearing old transitions', async () => {
		const samples: boolean[][] = [];
		const sample = system([read(Keyboard)], (keyboard) => {
			samples.push([
				keyboard.held(KeyboardKey.Space),
				keyboard.pressed(KeyboardKey.Space),
				keyboard.released(KeyboardKey.Space),
				keyboard.held(KeyboardKey.IntlYen),
				keyboard.pressed(KeyboardKey.IntlYen),
				keyboard.released(KeyboardKey.IntlYen)
			]);
		}).after(publishKeyboard);
		await using world = await createWorld()
			.registerSystem(sample)
			.addPlugin(BrowserKeyboard)
			.build();

		dispatch('keydown', { code: 'Space', repeat: false });
		dispatch('keyup', { code: 'Space' });
		dispatch('keydown', { code: 'IntlYen', repeat: false });
		await world.tick();

		dispatch('keydown', { code: 'IntlYen', repeat: true });
		await world.tick();
		dispatch('blur');
		await world.tick();
		await world.tick();

		expect(samples).toEqual([
			[false, true, true, true, true, false],
			[false, false, false, true, false, false],
			[false, false, false, false, false, true],
			[false, false, false, false, false, false]
		]);
	});

	it('accumulates movement and wheel deltas and keeps button edges', async () => {
		const samples: Array<Array<number | boolean>> = [];
		const sample = system([read(Mouse)], (mouse) => {
			samples.push([
				mouse.x, mouse.y, mouse.deltaX, mouse.deltaY, mouse.wheelX, mouse.wheelY,
				mouse.held(MouseButton.Forward),
				mouse.pressed(MouseButton.Forward),
				mouse.released(MouseButton.Forward)
			]);
		}).after(publishMouse);
		await using world = await createWorld()
			.registerSystem(sample)
			.addPlugin(BrowserMouse)
			.build();

		dispatch('mousemove', { clientX: 10, clientY: 20, movementX: 3, movementY: -2 });
		dispatch('mousemove', { clientX: 14, clientY: 25, movementX: 4, movementY: 5 });
		dispatch('wheel', { clientX: 14, clientY: 25, deltaX: 2, deltaY: 3, deltaMode: 0 });
		dispatch('wheel', { clientX: 14, clientY: 25, deltaX: -1, deltaY: 2, deltaMode: 1 });
		dispatch('mousedown', { clientX: 14, clientY: 25, button: MouseButton.Forward });
		dispatch('mouseup', { clientX: 14, clientY: 25, button: MouseButton.Forward });
		await world.tick();
		await world.tick();

		expect(samples).toEqual([
			[14, 25, 7, 3, -14, 35, false, true, true],
			[14, 25, 0, 0, 0, 0, false, false, false]
		]);
	});

	it('keeps arriving input out of the snapshot until the next tick', async () => {
		const samples: boolean[] = [];
		const sample = system([read(Keyboard)], (keyboard) => {
			if (samples.length === 0) {
				dispatch('keydown', { code: 'KeyW', repeat: false });
			}
			samples.push(keyboard.pressed(KeyboardKey.W));
		});
		await using world = await createWorld()
			.addPlugin(BrowserKeyboard)
			.registerSystem(sample)
			.build();

		await world.tick();
		await world.tick();
		expect(samples).toEqual([false, true]);
	});

	it('composes the device plugins and removes the same listener references on disposal', async () => {
		const add = vi.spyOn(target, 'addEventListener');
		const remove = vi.spyOn(target, 'removeEventListener');
		const world = await createWorld()
			.addPlugin(BrowserInput)
			.addPlugin(BrowserKeyboard)
			.addPlugin(BrowserMouse)
			.build();

		await world.dispose();

		expect(world.plugins).toEqual([BrowserInput, BrowserKeyboard, BrowserMouse]);
		expect(add.mock.calls.map(([type]) => type)).toEqual([
			'keydown', 'keyup', 'blur', 'mousedown', 'mouseup', 'mousemove', 'wheel', 'blur'
		]);
		for (const [type, handler] of add.mock.calls) {
			expect(remove).toHaveBeenCalledWith(type, handler);
		}
		expect(remove).toHaveBeenCalledTimes(add.mock.calls.length);
	});

	it('shares the backing buffers at initialization and updates their views in place', () => {
		const keyboard = Keyboard.create();
		const mouse = Mouse.create();
		keyboard.init();
		mouse.init();

		try {
			const keyboardBuffer = keyboard.drainChanges();
			const mouseBuffer = mouse.drainChanges();
			if (!keyboardBuffer || !mouseBuffer) {
				throw new Error('Expected both resources to publish their initial buffer');
			}

			expect(keyboardBuffer).toBeInstanceOf(SharedArrayBuffer);
			expect(keyboardBuffer.byteLength).toBe(183);
			const keyboardReader = Keyboard.create();
			const mouseReader = Mouse.create();
			keyboardReader.applyChanges(keyboardBuffer);
			mouseReader.applyChanges(mouseBuffer);

			dispatch('keydown', { code: 'F24', repeat: false });
			dispatch('mousemove', { clientX: 24, clientY: 18, movementX: 5, movementY: -2 });
			keyboard.publish();
			mouse.publish();

			expect(keyboardReader.pressed(KeyboardKey.F24)).toBe(true);
			expect([mouseReader.x, mouseReader.y, mouseReader.deltaX, mouseReader.deltaY]).toEqual([24, 18, 5, -2]);
			expect(keyboard.drainChanges()).toBeUndefined();
			expect(mouse.drainChanges()).toBeUndefined();
		} finally {
			keyboard.dispose();
			mouse.dispose();
		}
	});
});
