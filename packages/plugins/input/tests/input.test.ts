import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreTick, assert, createWorld, phase, read, system } from '@dark-star/ecs';

import {
	BrowserInput, BrowserKeyboard, BrowserMouse, BrowserPen, BrowserTouch, hasModifier, InputEventSequence, InputModifier, InputPhase,
	Keyboard, KeyboardEventKind, KeyboardInputEvent, KeyboardKey,
	Mouse, MouseButton, MouseEventKind, MouseInputEvent,
	publishMouse
} from '../src';

let target: EventTarget;

function dispatch(type: string, properties: Record<string, string | number | boolean> = {}): number {
	const event = Object.assign(new Event(type), properties);
	target.dispatchEvent(event);
	return event.timeStamp;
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
	it('publishes keyboard and mouse before a dependent input mapping phase within PreTick', async () => {
		const MapActions = phase(PreTick).after(InputPhase);
		const samples: boolean[][] = [];
		const readActions = system([read(Keyboard), read(Mouse)], (keyboard, mouse) => {
			samples.push([keyboard.pressed(KeyboardKey.Space), mouse.pressed(MouseButton.Primary)]);
		});
		await using world = await createWorld()
			.registerSystem(readActions, MapActions)
			.addPlugin(BrowserInput())
			.build();

		dispatch('keydown', { code: 'Space', repeat: false });
		dispatch('pointerdown', { pointerType: 'mouse', buttons: 1, clientX: 0, clientY: 0, button: MouseButton.Primary });
		await world.tick();
		await world.tick();

		expect(samples).toEqual([[true, true], [false, false]]);
	});

	it('keeps quick taps and held keys while clearing old transitions', async () => {
		const samples: boolean[][] = [];
		const transitions: number[][][] = [];
		const sample = system([read(Keyboard), read(KeyboardInputEvent)], (keyboard, events) => {
			samples.push([
				keyboard.held(KeyboardKey.Space),
				keyboard.pressed(KeyboardKey.Space),
				keyboard.released(KeyboardKey.Space),
				keyboard.held(KeyboardKey.IntlYen),
				keyboard.pressed(KeyboardKey.IntlYen),
				keyboard.released(KeyboardKey.IntlYen)
			]);
			const rows: number[][] = [];
			for (const [count, { kind, key, timestamp, sequence }] of events) {
				assert(kind instanceof Uint8Array && key instanceof Uint16Array);
				assert(timestamp instanceof Float64Array && sequence instanceof Float64Array);
				for (let row = 0; row < count; row++) {
					rows.push([kind[row], key[row], timestamp[row], sequence[row]]);
				}
			}
			transitions.push(rows);
		});
		await using world = await createWorld()
			.registerSystem(sample)
			.addPlugin(BrowserKeyboard())
			.build();

		const spaceDown = dispatch('keydown', { code: 'Space', repeat: false });
		dispatch('keydown', { code: 'Space', repeat: false });
		dispatch('keydown', { code: 'Unidentified', repeat: false });
		const spaceUp = dispatch('keyup', { code: 'Space' });
		const yenDown = dispatch('keydown', { code: 'IntlYen', repeat: false });
		await world.tick();

		dispatch('keydown', { code: 'IntlYen', repeat: true });
		await world.tick();
		const blur = dispatch('blur');
		await world.tick();
		await world.tick();

		expect(samples).toEqual([
			[false, true, true, true, true, false],
			[false, false, false, true, false, false],
			[false, false, false, false, false, true],
			[false, false, false, false, false, false]
		]);
		expect(transitions).toEqual([
			[
				[KeyboardEventKind.Pressed, KeyboardKey.Space, spaceDown, 0],
				[KeyboardEventKind.Released, KeyboardKey.Space, spaceUp, 1],
				[KeyboardEventKind.Pressed, KeyboardKey.IntlYen, yenDown, 2]
			],
			[],
			[[KeyboardEventKind.Released, KeyboardKey.IntlYen, blur, 3]],
			[]
		]);
	});

	it('publishes individual mouse samples and cancels input on blur', async () => {
		await using world = await createWorld().addPlugin(BrowserMouse()).build();
		const stream = world.events.get(MouseInputEvent)!;

		const movement = dispatch('pointermove', {
			pointerType: 'mouse', buttons: 0,
			clientX: 10, clientY: 20, movementX: 3, movementY: -2, shiftKey: true, altKey: true
		});
		const scroll = dispatch('wheel', {
			clientX: 14, clientY: 25, deltaX: 0.5, deltaY: -0.5, deltaMode: 2, metaKey: true
		});
		const down = dispatch('pointerdown', { pointerType: 'mouse', buttons: 16, clientX: 14, clientY: 25, button: MouseButton.Forward, ctrlKey: true });
		dispatch('pointerdown', { pointerType: 'mouse', buttons: 16, clientX: 14, clientY: 25, button: MouseButton.Forward });
		dispatch('pointerdown', { pointerType: 'mouse', clientX: 14, clientY: 25, button: 7, buttons: 16 });
		expect(stream.count).toBe(0);
		await world.tick();

		expect(stream.count).toBe(3);
		expect(stream.get(0)).toMatchObject({
			kind: MouseEventKind.Moved, x: 10, y: 20, deltaX: 3, deltaY: -2, timestamp: movement, sequence: 0,
			modifiers: InputModifier.Shift | InputModifier.Alt
		});
		expect(stream.get(1)).toMatchObject({
			kind: MouseEventKind.Scrolled, x: 14, y: 25, deltaX: 400, deltaY: -300, timestamp: scroll, sequence: 1,
			modifiers: InputModifier.Meta
		});
		expect(stream.get(2)).toMatchObject({
			kind: MouseEventKind.Pressed, button: MouseButton.Forward, x: 14, y: 25,
			deltaX: 0, deltaY: 0, timestamp: down, sequence: 2, modifiers: InputModifier.Control
		});

		const blur = dispatch('blur');
		await world.tick();
		expect(stream.count).toBe(1);
		expect(stream.get(0)).toMatchObject({
			kind: MouseEventKind.Canceled, x: 14, y: 25,
			deltaX: 0, deltaY: 0, timestamp: blur, sequence: 3, modifiers: 0
		});
		expect(world.resources.get(Mouse).held(MouseButton.Forward)).toBe(false);
		expect(world.resources.get(Mouse).released(MouseButton.Forward)).toBe(true);

		dispatch('pointerup', { pointerType: 'mouse', buttons: 0, clientX: 14, clientY: 25, button: MouseButton.Forward });
		await world.tick();
		expect(stream.count).toBe(0);

		dispatch('blur');
		await world.tick();
		expect(stream.count).toBe(1);
		expect(stream.get(0).kind).toBe(MouseEventKind.Canceled);
		expect(world.resources.get(Mouse).released(MouseButton.Forward)).toBe(false);
	});

	it('queues one cancellation when a mouse pointercancel clears multiple held buttons', async () => {
		await using world = await createWorld().addPlugin(BrowserMouse()).build();
		const stream = world.events.get(MouseInputEvent)!;
		const mouse = world.resources.get(Mouse);
		const point = { clientX: 12, clientY: 24 };

		dispatch('pointerdown', { pointerType: 'mouse', buttons: 1, ...point, button: MouseButton.Primary });
		dispatch('pointermove', { ...point, pointerType: 'mouse', button: MouseButton.Secondary, buttons: 3 });
		dispatch('pointercancel', { pointerType: 'pen' });
		await world.tick();
		expect(stream.count).toBe(2);
		expect(mouse.held(MouseButton.Primary)).toBe(true);
		expect(mouse.held(MouseButton.Secondary)).toBe(true);

		const canceled = dispatch('pointercancel', { pointerType: 'mouse' });
		dispatch('pointerup', { pointerType: 'mouse', buttons: 0, ...point, button: MouseButton.Primary });
		dispatch('pointerup', { pointerType: 'mouse', buttons: 0, ...point, button: MouseButton.Secondary });
		await world.tick();
		expect(stream.count).toBe(1);
		expect(stream.get(0)).toMatchObject({
			kind: MouseEventKind.Canceled, x: 12, y: 24, timestamp: canceled, sequence: 2
		});
		expect(mouse.held(MouseButton.Primary)).toBe(false);
		expect(mouse.held(MouseButton.Secondary)).toBe(false);
		expect(mouse.released(MouseButton.Primary)).toBe(true);
		expect(mouse.released(MouseButton.Secondary)).toBe(true);
	});

	it('distinguishes capture loss after pointerup from an interrupted drag', async () => {
		vi.stubGlobal('HTMLElement', EventTarget);
		const surface = Object.assign(new HTMLElement(), {
			setPointerCapture: vi.fn(),
			hasPointerCapture: () => false
		});
		await using world = await createWorld()
			.addPlugin(BrowserMouse({ target: surface }))
			.build();
		const stream = world.events.get(MouseInputEvent)!;
		const pointer = { pointerType: 'mouse', pointerId: 1 };
		const button = { clientX: 12, clientY: 24, button: MouseButton.Primary };
		const press = () => {
			const down = Object.assign(new Event('pointerdown'), pointer, button, { buttons: 1 });
			Object.defineProperty(down, 'isTrusted', { value: true });
			surface.dispatchEvent(down);
		};

		press();
		surface.dispatchEvent(Object.assign(new Event('pointerup'), pointer, button, { buttons: 0 }));
		surface.dispatchEvent(Object.assign(new Event('lostpointercapture'), pointer));
		await world.tick();
		expect(surface.setPointerCapture).toHaveBeenCalledWith(pointer.pointerId);
		expect(stream.count).toBe(2);
		expect(stream.get(1).kind).toBe(MouseEventKind.Released);

		press();
		surface.dispatchEvent(Object.assign(new Event('lostpointercapture'), pointer));
		surface.dispatchEvent(Object.assign(new Event('pointerup'), pointer, button, { buttons: 0 }));
		await world.tick();
		expect(stream.count).toBe(2);
		expect(stream.get(1).kind).toBe(MouseEventKind.Canceled);

		press();
		surface.dispatchEvent(Object.assign(new Event('pointercancel'), pointer));
		surface.dispatchEvent(Object.assign(new Event('lostpointercapture'), pointer));
		await world.tick();
		expect(stream.count).toBe(2);
		expect(stream.get(1).kind).toBe(MouseEventKind.Canceled);
	});

	it('reads the modifiers on a physical release from the event column', async () => {
		const samples: boolean[][] = [];
		const readModifiers = system([read(MouseInputEvent)], (mouse) => {
			for (const [count, { modifiers }] of mouse) {
				assert(modifiers instanceof Uint8Array);
				for (let row = 0; row < count; row++) {
					const mask = modifiers[row];
					samples.push([
						hasModifier(mask, InputModifier.Shift),
						hasModifier(mask, InputModifier.Control),
						hasModifier(mask, InputModifier.Alt),
						hasModifier(mask, InputModifier.Meta)
					]);
				}
			}
		})
			.after(publishMouse);
		await using world = await createWorld()
			.addPlugin(BrowserMouse())
			.registerSystem(readModifiers)
			.build();

		dispatch('pointerdown', { pointerType: 'mouse', buttons: 1, clientX: 0, clientY: 0, button: MouseButton.Primary, shiftKey: true, altKey: true });
		dispatch('pointerup', {
			pointerType: 'mouse', buttons: 0,
			clientX: 0, clientY: 0, button: MouseButton.Primary, shiftKey: true, ctrlKey: true, altKey: true, metaKey: true
		});
		await world.tick();

		expect(samples).toEqual([[true, false, true, false], [true, true, true, true]]);
	});

	it('shares sequence numbers between devices and starts a fresh sequence in each world', async () => {
		await using first = await createWorld().addPlugin(BrowserInput()).build();
		dispatch('keydown', { code: 'Space', repeat: false });
		await first.tick();
		expect(first.events.get(KeyboardInputEvent)!.get(0).sequence).toBe(0);

		await using second = await createWorld().addPlugin(BrowserInput()).build();
		dispatch('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 2, clientY: 0, movementX: 2, movementY: 0 });
		dispatch('keydown', { code: 'ShiftLeft', repeat: false });
		dispatch('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 7, clientY: 0, movementX: 5, movementY: 0 });
		await first.tick();
		await second.tick();

		const firstMouse = first.events.get(MouseInputEvent)!;
		const secondMouse = second.events.get(MouseInputEvent)!;
		expect([
			firstMouse.get(0).sequence, first.events.get(KeyboardInputEvent)!.get(0).sequence, firstMouse.get(1).sequence
		]).toEqual([1, 2, 3]);
		expect([
			secondMouse.get(0).sequence, second.events.get(KeyboardInputEvent)!.get(0).sequence, secondMouse.get(1).sequence
		]).toEqual([0, 1, 2]);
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
		});
		await using world = await createWorld()
			.registerSystem(sample)
			.addPlugin(BrowserMouse())
			.build();

		dispatch('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 10, clientY: 20, movementX: 3, movementY: -2 });
		dispatch('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 14, clientY: 25, movementX: 4, movementY: 5 });
		dispatch('wheel', { clientX: 14, clientY: 25, deltaX: 2, deltaY: 3, deltaMode: 0 });
		dispatch('wheel', { clientX: 14, clientY: 25, deltaX: -1, deltaY: 2, deltaMode: 1 });
		dispatch('pointerdown', { pointerType: 'mouse', buttons: 16, clientX: 14, clientY: 25, button: MouseButton.Forward });
		dispatch('pointerup', { pointerType: 'mouse', buttons: 0, clientX: 14, clientY: 25, button: MouseButton.Forward });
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
			.addPlugin(BrowserKeyboard())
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
			.addPlugin(BrowserInput())
			.addPlugin(BrowserKeyboard())
			.addPlugin(BrowserMouse())
			.addPlugin(BrowserTouch())
			.addPlugin(BrowserPen())
			.build();

		await world.dispose();

		expect(world.plugins).toEqual([BrowserInput(), BrowserKeyboard(), BrowserMouse(), BrowserTouch(), BrowserPen()]);
		const types = add.mock.calls.map(([type]) => type);
		expect(types.filter((type) => type === 'pointerdown')).toHaveLength(3);
		expect(types).toContain('wheel');
		expect(types).toContain('keydown');
		expect(types).not.toContain('mousedown');
		for (const [type, handler] of add.mock.calls) {
			expect(remove).toHaveBeenCalledWith(type, handler);
		}
		expect(remove).toHaveBeenCalledTimes(add.mock.calls.length);
	});

	it('resolves an element selector at startup and scopes keyboard and mouse', async () => {
		const surface = new EventTarget();
		const outside = new EventTarget();
		const querySelector = vi.fn(() => surface);
		vi.stubGlobal('document', { querySelector });
		vi.stubGlobal('HTMLElement', EventTarget);
		const input = BrowserInput({ target: '#game' });
		expect(querySelector).not.toHaveBeenCalled();

		await using world = await createWorld().addPlugin(input).build();
		expect(querySelector).toHaveBeenCalledWith('#game');
		const keyboard = world.resources.get(Keyboard);
		const mouse = world.resources.get(Mouse);

		dispatch('keydown', { code: 'KeyW' });
		dispatch('pointerdown', { pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 20, button: MouseButton.Primary });
		const outsideWheel = Object.assign(new Event('wheel', { cancelable: true }), { deltaY: 40 });
		expect(outside.dispatchEvent(outsideWheel)).toBe(true);
		await world.tick();
		expect(keyboard.held(KeyboardKey.W)).toBe(false);
		expect(mouse.held(MouseButton.Primary)).toBe(false);
		expect(mouse.wheelY).toBe(0);

		surface.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW' }));
		surface.dispatchEvent(Object.assign(new Event('pointerdown'), {
			pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 20, button: MouseButton.Primary
		}));
		const wheel = Object.assign(new Event('wheel', { cancelable: true }), {
			clientX: 10, clientY: 20, deltaX: 0, deltaY: 15, deltaMode: 0
		});
		expect(surface.dispatchEvent(wheel)).toBe(false);
		await world.tick();
		expect(keyboard.held(KeyboardKey.W)).toBe(true);
		expect(mouse.held(MouseButton.Primary)).toBe(true);
		expect(mouse.wheelY).toBe(15);

		dispatch('blur');
		await world.tick();
		expect(keyboard.released(KeyboardKey.W)).toBe(true);
		expect(mouse.released(MouseButton.Primary)).toBe(true);
	});

	it('publishes mouse departures from a scoped target and detaches the listener', async () => {
		const surface = new EventTarget();
		const add = vi.spyOn(surface, 'addEventListener');
		const remove = vi.spyOn(surface, 'removeEventListener');
		await using world = await createWorld()
			.addPlugin(BrowserMouse({ target: surface as HTMLElement }))
			.build();
		const events = world.events.get(MouseInputEvent)!;
		const mouse = world.resources.get(Mouse);

		surface.dispatchEvent(Object.assign(new Event('pointerdown'), {
			pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 20, button: MouseButton.Primary
		}));
		surface.dispatchEvent(Object.assign(new Event('pointerleave'), {
			pointerType: 'pen', clientX: 120, clientY: 22
		}));
		const leave = Object.assign(new Event('pointerleave'), {
			pointerType: 'mouse', clientX: 200, clientY: 30, shiftKey: true
		});
		surface.dispatchEvent(leave);
		expect(events.count).toBe(0);

		await world.tick();
		expect(events.count).toBe(2);
		expect(events.get(0).kind).toBe(MouseEventKind.Pressed);
		expect(events.get(1)).toMatchObject({
			kind: MouseEventKind.LeftTarget, x: 200, y: 30, deltaX: 0, deltaY: 0,
			modifiers: InputModifier.Shift, timestamp: leave.timeStamp, sequence: 1
		});
		expect([mouse.x, mouse.y]).toEqual([200, 30]);
		expect(mouse.held(MouseButton.Primary)).toBe(true);
		expect(mouse.released(MouseButton.Primary)).toBe(false);
		await world.tick();
		expect(events.count).toBe(0);

		await world.dispose();
		const listener = add.mock.calls.find(([type]) => type === 'pointerleave')?.[1];
		expect(listener).toBeDefined();
		expect(remove).toHaveBeenCalledWith('pointerleave', listener);
	});

	it('fails to build when a configured selector matches no element', async () => {
		vi.stubGlobal('document', { querySelector: () => null });
		const builder = createWorld().addPlugin(BrowserInput({ target: '#missing' }));
		await expect(builder.build()).rejects.toThrow('Browser input target not found: #missing');
	});

	it('fails to build when a selector matches a non-HTML element', async () => {
		vi.stubGlobal('HTMLElement', class extends EventTarget {});
		vi.stubGlobal('document', { querySelector: () => new EventTarget() });
		const builder = createWorld().addPlugin(BrowserInput({ target: 'svg' }));

		await expect(builder.build()).rejects.toThrow('Browser input target must be an HTML element: svg');
	});

	it('allows the keyboard and mouse to use different element targets', async () => {
		const keyboardTarget = new EventTarget();
		const mouseTarget = new EventTarget();
		const builder = createWorld()
			.addPlugin(BrowserKeyboard({ target: keyboardTarget as HTMLElement }))
			.addPlugin(BrowserMouse({ target: mouseTarget as HTMLElement }));
		await using world = await builder.build();

		mouseTarget.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW' }));
		keyboardTarget.dispatchEvent(Object.assign(new Event('pointerdown'), {
			pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 20, button: MouseButton.Primary
		}));
		await world.tick();
		expect(world.resources.get(Keyboard).held(KeyboardKey.W)).toBe(false);
		expect(world.resources.get(Mouse).held(MouseButton.Primary)).toBe(false);

		keyboardTarget.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW' }));
		mouseTarget.dispatchEvent(Object.assign(new Event('pointerdown'), {
			pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 20, button: MouseButton.Primary
		}));
		await world.tick();
		expect(world.resources.get(Keyboard).held(KeyboardKey.W)).toBe(true);
		expect(world.resources.get(Mouse).held(MouseButton.Primary)).toBe(true);
	});

	it('shares the backing buffers at initialization and updates their views in place', () => {
		const nextSequence = InputEventSequence.create();
		const keyboard = Keyboard.create(nextSequence);
		const mouse = Mouse.create(nextSequence);
		keyboard.init();
		mouse.init();
		keyboard.attach();
		mouse.attach();

		try {
			const keyboardBuffer = keyboard.drainChanges();
			const mouseBuffer = mouse.drainChanges();
			if (!keyboardBuffer || !mouseBuffer) {
				throw new Error('Expected both resources to publish their initial buffer');
			}

			expect(keyboardBuffer).toBeInstanceOf(SharedArrayBuffer);
			expect(keyboardBuffer.byteLength).toBe(183);
			const workerSequence = InputEventSequence.create();
			const keyboardReader = Keyboard.create(workerSequence);
			const mouseReader = Mouse.create(workerSequence);
			keyboardReader.applyChanges(keyboardBuffer);
			mouseReader.applyChanges(mouseBuffer);

			dispatch('keydown', { code: 'F24', repeat: false });
			dispatch('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 24, clientY: 18, movementX: 5, movementY: -2 });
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
