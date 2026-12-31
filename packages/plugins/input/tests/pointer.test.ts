import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assert, createWorld, read, system } from '@dark-star/ecs';

import {
	BrowserInput, BrowserMouse, BrowserPen, BrowserTouch, InputEventSequence, InputModifier,
	KeyboardInputEvent, Mouse, MouseButton, MouseEventKind, MouseInputEvent,
	Pen, PenButton, PenEventKind, PenInputEvent, Touch, TouchEventKind, TouchInputEvent
} from '../src';

const pointer = (type: string, init: PointerEventInit, target: EventTarget = window): number => {
	const event = Object.assign(new Event(type), {
		pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 12, clientY: 23,
		buttons: 0, pressure: 0, tiltX: 0, tiltY: 0, movementX: 0, movementY: 0
	}, init);

	if (target !== window) {
		Object.defineProperty(event, 'isTrusted', { value: true });
	}
	target.dispatchEvent(event);
	return event.timeStamp;
};

const surface = () => Object.assign(new EventTarget(), {
	setPointerCapture: vi.fn(),
	hasPointerCapture: () => true,
	releasePointerCapture: vi.fn()
}) as unknown as HTMLElement;

beforeEach(() => {
	vi.stubGlobal('window', new EventTarget());
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('Pointer devices', () => {
	it('publishes independent snapshots before Tick and sequences all devices in capture order', async () => {
		const samples: number[][] = [];
		const inspect = system([read(Touch), read(Pen)], (touch, pen) => {
			samples.push([touch.count, pen.pressure]);
		});
		await using world = await createWorld()
			.registerSystem(inspect)
			.addPlugin(BrowserInput())
			.build();

		pointer('pointerdown', { pointerId: 11 });
		window.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Space' }));
		pointer('pointerdown', { pointerType: 'pen', pointerId: 12, buttons: 1, pressure: 0.75 });
		pointer('pointermove', { pointerType: 'mouse', clientX: 42 });
		pointer('pointerup', { pointerId: 11 });
		for (const type of ['mousedown', 'mousemove', 'mouseup']) {
			window.dispatchEvent(Object.assign(new Event(type), { clientX: 98, button: 0 }));
		}
		await world.tick();

		expect(samples).toEqual([[0, 0.75]]);
		expect(world.events.get(TouchInputEvent)!.get(0).sequence).toBe(0);
		expect(world.events.get(KeyboardInputEvent)!.get(0).sequence).toBe(1);
		expect(world.events.get(PenInputEvent)!.get(0).sequence).toBe(2);
		expect(world.events.get(MouseInputEvent)!.get(0).sequence).toBe(3);
		expect(world.events.get(TouchInputEvent)!.get(1).sequence).toBe(4);
		expect(world.events.get(MouseInputEvent)!.count).toBe(1);
		expect(world.resources.get(Mouse).x).toBe(42);
		expect(world.resources.get(Mouse).pressed(MouseButton.Primary)).toBe(false);
	});

	it('keeps mouse movement at a button change when only the viewport position changed', async () => {
		await using world = await createWorld().addPlugin(BrowserMouse()).build();
		const events = world.events.get(MouseInputEvent)!;
		pointer('pointerdown', { pointerType: 'mouse', buttons: 1 });
		pointer('pointermove', { pointerType: 'mouse', buttons: 3, clientX: 20 });
		pointer('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 20 });
		await world.tick();

		expect(events.count).toBe(4);
		expect(events.get(1)).toMatchObject({ kind: MouseEventKind.Pressed, button: MouseButton.Secondary });
		expect(events.get(2)).toMatchObject({ kind: MouseEventKind.Moved, x: 20, deltaX: 0 });
		expect(events.get(3)).toMatchObject({ kind: MouseEventKind.Released, button: MouseButton.Secondary });
		expect(world.resources.get(Mouse).deltaX).toBe(0);
	});

	it('preserves simultaneous mouse buttons without creating motion for stationary changes', async () => {
		await using world = await createWorld().addPlugin(BrowserMouse()).build();
		const mouse = world.resources.get(Mouse);
		const stream = world.events.get(MouseInputEvent)!;

		pointer('pointerdown', { pointerType: 'mouse', buttons: 1 });
		pointer('pointermove', { pointerType: 'mouse', buttons: 3, shiftKey: true });
		pointer('pointermove', { pointerType: 'mouse', buttons: 7 });
		pointer('pointermove', { pointerType: 'mouse', buttons: 5, movementX: 2 });
		pointer('pointermove', { pointerType: 'mouse', buttons: 4 });
		pointer('pointerup', { pointerType: 'mouse' });
		await world.tick();

		expect(stream.count).toBe(7);
		expect(stream.get(1)).toMatchObject({
			kind: MouseEventKind.Pressed, button: MouseButton.Secondary, modifiers: InputModifier.Shift
		});
		expect(stream.get(2).button).toBe(MouseButton.Middle);
		expect(stream.get(3)).toMatchObject({ kind: MouseEventKind.Released, button: MouseButton.Secondary });
		expect(stream.get(4)).toMatchObject({ kind: MouseEventKind.Moved, deltaX: 2 });
		expect(stream.get(5).button).toBe(MouseButton.Primary);
		expect(stream.get(6).button).toBe(MouseButton.Middle);
		for (const button of [MouseButton.Primary, MouseButton.Middle, MouseButton.Secondary]) {
			expect(mouse.pressed(button)).toBe(true);
			expect(mouse.released(button)).toBe(true);
			expect(mouse.held(button)).toBe(false);
		}
	});
});

describe('Touch', () => {
	it('tracks simultaneous fingers by ID, compacts slots and expires only transient state', async () => {
		await using world = await createWorld().addPlugin(BrowserTouch()).build();
		const touch = world.resources.get(Touch);
		const events = world.events.get(TouchInputEvent)!;
		pointer('pointermove', { pointerId: 55 });
		pointer('pointerdown', { pointerId: 0 });
		const start = pointer('pointerdown', { pointerId: 42, isPrimary: false });
		pointer('pointermove', { pointerId: 42, clientX: 10, clientY: 29 });
		pointer('pointermove', { pointerId: 42, clientX: 15.5, clientY: 26.5 });
		expect(touch.count).toBe(0);
		await world.tick();

		expect(touch.count).toBe(2);
		expect(touch.at(0).id).toBe(0);
		expect(touch.get(42)).toBe(touch.at(1));
		expect(touch.at(1)).toMatchObject({
			id: 42, x: 15.5, y: 26.5, startX: 12, startY: 23, startTime: start,
			deltaX: 3.5, deltaY: 3.5, pressed: true
		});
		expect(events.count).toBe(4);
		expect(events.get(2)).toMatchObject({ id: 42, x: 10, y: 29, kind: TouchEventKind.Moved });
		pointer('pointerup', { pointerId: 0 });
		expect(touch.count).toBe(2);
		await world.tick();
		expect(touch.count).toBe(1);
		expect(touch.get(0)).toBeUndefined();
		expect(touch.at(0)).toMatchObject({ id: 42, startTime: start, pressed: false, deltaX: 0, deltaY: 0 });
		expect(() => touch.at(1)).toThrow();
		expect(() => touch.at(-1)).toThrow();
		expect(() => touch.at(0.5)).toThrow();

		pointer('pointerdown', { pointerId: 0, clientX: 55 });
		await world.tick();
		expect(touch.get(0)).toMatchObject({ pressed: true, x: 55, startX: 55, deltaX: 0 });
		window.dispatchEvent(new Event('blur'));
		await world.tick();
		expect(touch.count).toBe(0);
		expect(events.count).toBe(2);
		expect(events.get(0).kind).toBe(TouchEventKind.Canceled);
		expect(events.get(1).kind).toBe(TouchEventKind.Canceled);
	});

	it('keeps rapid taps across pages with the original coordinates and modifiers', async () => {
		await using world = await createWorld().addPlugin(BrowserTouch()).build();
		const events = world.events.get(TouchInputEvent)!;
		const count = events.pageCapacity + 1;
		for (let index = 0; index < count; index++) {
			pointer('pointerdown', { clientX: index, ctrlKey: true });
			pointer('pointerup', { clientX: index + 1 });
		}
		await world.tick();
		expect(world.resources.get(Touch).count).toBe(0);
		expect(events.count).toBe(count * 2);
		expect(events.get(0)).toMatchObject({ kind: TouchEventKind.Pressed, x: 0, modifiers: InputModifier.Control });
		expect(events.get(events.count - 1)).toMatchObject({
			kind: TouchEventKind.Released, x: count, modifiers: 0, sequence: count * 2 - 1
		});
		await world.tick();
		expect(events.count).toBe(0);
	});

	it('cancels only the interrupted capture and ignores late releases and normal capture loss', async () => {
		const canvas = surface();
		await using world = await createWorld().addPlugin(BrowserTouch({ target: canvas })).build();
		const events = world.events.get(TouchInputEvent)!;
		pointer('pointerdown', { pointerId: 9 });
		pointer('pointerdown', { pointerId: 1 }, canvas);
		pointer('pointerdown', { pointerId: 2 }, canvas);
		pointer('lostpointercapture', { pointerId: 1 }, canvas);
		pointer('pointerup', { pointerId: 1 }, canvas);
		await world.tick();
		expect(canvas.setPointerCapture).toHaveBeenCalledTimes(2);
		expect(world.resources.get(Touch).at(0).id).toBe(2);
		expect(events.count).toBe(3);
		expect(events.get(2)).toMatchObject({ kind: TouchEventKind.Canceled, id: 1, modifiers: 0 });

		pointer('pointerup', { pointerId: 2 }, canvas);
		pointer('lostpointercapture', { pointerId: 2 }, canvas);
		pointer('pointerdown', { pointerId: 3 }, canvas);
		pointer('pointercancel', { pointerId: 3 }, canvas);
		pointer('lostpointercapture', { pointerId: 3 }, canvas);
		await world.tick();
		expect(events.count).toBe(3);
		expect(events.get(0).kind).toBe(TouchEventKind.Released);
		expect(events.get(2).kind).toBe(TouchEventKind.Canceled);
	});

	it('shares snapshots and grows only at publication when the active set exceeds capacity', () => {
		const main = Touch.create(InputEventSequence.create());
		const worker = Touch.create(InputEventSequence.create());
		main.init();
		main.attach();
		try {
			const initial = main.drainChanges();
			assert(initial);
			worker.applyChanges(initial);
			pointer('pointerdown', { pointerId: 0 });
			main.publish();
			expect(worker.at(0).pressed).toBe(true);
			for (let id = 1; id < 25; id++) {
				pointer('pointerdown', { pointerId: id });
			}
			expect(main.drainChanges()).toBeUndefined();
			expect(worker.count).toBe(1);
			main.publish();
			const grown = main.drainChanges();
			assert(grown);
			worker.applyChanges(grown);
			expect(worker.count).toBe(25);
			expect(worker.get(24)?.pressed).toBe(true);
			main.publish();
			expect(worker.get(24)?.pressed).toBe(false);
			expect(main.drainChanges()).toBeUndefined();
		} finally {
			main.dispose();
		}
	});
});

describe('Pen', () => {
	const pen = { pointerType: 'pen', pointerId: 9 };

	it('preserves pressure and tilt samples, ignores secondary pens and publishes hover and chords', async () => {
		await using world = await createWorld().addPlugin(BrowserPen()).build();
		const state = world.resources.get(Pen);
		const events = world.events.get(PenInputEvent)!;
		pointer('pointerdown', { ...pen, isPrimary: false, buttons: 1 });
		pointer('pointermove', pen);
		await world.tick();
		expect(state.hovering).toBe(true);
		expect(events.count).toBe(1);
		expect(state.deltaX).toBe(0);

		const start = pointer('pointerdown', { ...pen, buttons: 1, pressure: 0.5, tiltX: -45, altKey: true });
		pointer('pointermove', { ...pen, buttons: 1, pressure: 0.75, tiltY: 70 });
		const moved = pointer('pointermove', { ...pen, buttons: 3, pressure: 1, clientX: 16, tiltX: 25, shiftKey: true });
		await world.tick();
		expect(events.count).toBe(4);
		expect(events.get(0)).toMatchObject({
			kind: PenEventKind.Pressed, button: PenButton.Tip, pressure: 0.5, tiltX: -45,
			modifiers: InputModifier.Alt, timestamp: start
		});
		expect(events.get(1)).toMatchObject({ kind: PenEventKind.Moved, pressure: 0.75, tiltY: 70 });
		expect(events.get(2)).toMatchObject({ kind: PenEventKind.Pressed, button: PenButton.Barrel, x: 16 });
		expect(events.get(3)).toMatchObject({
			kind: PenEventKind.Moved, x: 16, pressure: 1, tiltX: 25, modifiers: InputModifier.Shift,
			timestamp: moved, sequence: events.get(2).sequence + 1
		});
		expect(state.held(PenButton.Tip)).toBe(true);
		expect(state.pressed(PenButton.Barrel)).toBe(true);
		expect(state.hovering).toBe(false);
		expect(state.pressure).toBe(1);
		expect(state.deltaX).toBe(4);

		await world.tick();
		expect(events.count).toBe(0);
		expect(state.deltaX).toBe(0);
		expect(state.pressed(PenButton.Barrel)).toBe(false);
		expect(state.held(PenButton.Barrel)).toBe(true);

		pointer('pointermove', { ...pen, buttons: 2 });
		pointer('pointerup', pen);
		await world.tick();
		expect(state.released(PenButton.Barrel)).toBe(true);
		expect(state.released(PenButton.Tip)).toBe(true);
		expect(state.hovering).toBe(true);
		pointer('pointerleave', pen);
		await world.tick();
		expect(state.hovering).toBe(false);
		expect(events.get(0).kind).toBe(PenEventKind.LeftTarget);
	});

	it('reports motion once after a moving release and skips it for stationary button changes', async () => {
		await using world = await createWorld().addPlugin(BrowserPen()).build();
		const events = world.events.get(PenInputEvent)!;
		const state = world.resources.get(Pen);
		pointer('pointerdown', { ...pen, buttons: 1 });
		pointer('pointermove', { ...pen, buttons: 1, clientY: 28 });
		pointer('pointermove', { ...pen, buttons: 3, clientY: 28 });
		pointer('pointermove', { ...pen, buttons: 1, clientY: 29.5, pressure: 0.75 });
		await world.tick();

		expect(events.count).toBe(5);
		expect(events.get(1)).toMatchObject({ kind: PenEventKind.Moved, y: 28 });
		expect(events.get(2)).toMatchObject({ kind: PenEventKind.Pressed, button: PenButton.Barrel, y: 28 });
		expect(events.get(3)).toMatchObject({ kind: PenEventKind.Released, button: PenButton.Barrel, y: 29.5 });
		expect(events.get(4)).toMatchObject({ kind: PenEventKind.Moved, y: 29.5, pressure: 0.75 });
		expect(state.deltaY).toBe(6.5);

		pointer('pointermove', { ...pen, buttons: 3, clientY: 29.5, movementX: 1 });
		await world.tick();
		expect(events.count).toBe(2);
		expect(events.get(0)).toMatchObject({ kind: PenEventKind.Pressed, button: PenButton.Barrel });
		expect(events.get(1).kind).toBe(PenEventKind.Moved);
		expect(state.deltaX).toBe(0);
	});

	it.each(['lostpointercapture', 'pointercancel', 'blur'])(
		'keeps a stroke canceled when the pen moves with the tip down after %s',
		async (interruption) => {
			const canvas = surface();
			await using world = await createWorld().addPlugin(BrowserPen({ target: canvas })).build();
			const state = world.resources.get(Pen);
			const events = world.events.get(PenInputEvent)!;
			pointer('pointerdown', { ...pen, buttons: 1 }, canvas);
			await world.tick();

			if (interruption === 'blur') {
				window.dispatchEvent(new Event('blur'));
			} else {
				pointer(interruption, pen, canvas);
			}
			pointer('pointermove', { ...pen, buttons: 1, clientX: 30 }, canvas);
			await world.tick();
			expect(events.count).toBe(2);
			expect(events.get(0).kind).toBe(PenEventKind.Canceled);
			expect(events.get(1)).toMatchObject({ kind: PenEventKind.Moved, x: 30 });
			expect(state.held(PenButton.Tip)).toBe(false);
			expect(state.pressed(PenButton.Tip)).toBe(false);
			expect(state.released(PenButton.Tip)).toBe(true);

			// The pen lifts outside the surface, so it never delivers a pointerup here.
			pointer('pointerleave', { ...pen, buttons: 1 }, canvas);
			await world.tick();
			expect(state.held(PenButton.Tip)).toBe(false);
			expect(state.released(PenButton.Tip)).toBe(false);

			pointer('pointerdown', { ...pen, buttons: 1 }, canvas);
			await world.tick();
			expect(state.pressed(PenButton.Tip)).toBe(true);
			expect(state.held(PenButton.Tip)).toBe(true);
		}
	);

	it('resumes hover without a second release when a canceled pen lifts on the surface', async () => {
		const canvas = surface();
		await using world = await createWorld().addPlugin(BrowserPen({ target: canvas })).build();
		const state = world.resources.get(Pen);
		const events = world.events.get(PenInputEvent)!;
		pointer('pointerdown', { ...pen, buttons: 1 }, canvas);
		pointer('lostpointercapture', pen, canvas);
		pointer('pointermove', { ...pen, buttons: 3, pressure: 0.5 }, canvas);
		await world.tick();
		expect(state.held(PenButton.Tip)).toBe(false);
		expect(state.pressed(PenButton.Barrel)).toBe(false);

		pointer('pointerup', pen, canvas);
		await world.tick();
		expect(events.count).toBe(0);
		expect(state.pressure).toBe(0);
		expect(state.hovering).toBe(true);
		expect(state.released(PenButton.Tip)).toBe(false);
	});

	it('distinguishes releases from interruption and detaches both devices on disposal', async () => {
		const canvas = surface();
		const world = await createWorld()
			.addPlugin(BrowserPen({ target: canvas }))
			.addPlugin(BrowserTouch({ target: canvas }))
			.build();
		const events = world.events.get(PenInputEvent)!;
		const state = world.resources.get(Pen);
		pointer('pointerdown', { ...pen, buttons: 32 }, canvas);
		pointer('pointerup', pen, canvas);
		pointer('lostpointercapture', pen, canvas);
		await world.tick();
		expect(state.pressed(PenButton.Eraser)).toBe(true);
		expect(state.released(PenButton.Eraser)).toBe(true);
		expect(events.get(1)).toMatchObject({ button: PenButton.Eraser, kind: PenEventKind.Released });

		for (const interruption of ['pointercancel', 'lostpointercapture', 'blur']) {
			pointer('pointerdown', { ...pen, buttons: 1, pressure: 1 }, canvas);
			if (interruption === 'blur') {
				window.dispatchEvent(new Event('blur'));
			} else {
				pointer(interruption, pen, canvas);
			}
			pointer('lostpointercapture', pen, canvas);
			pointer('pointerup', pen, canvas);
			await world.tick();
			expect(events.count).toBe(2);
			expect(events.get(1)).toMatchObject({ kind: PenEventKind.Canceled, pressure: 0 });
			expect(state.held(PenButton.Tip)).toBe(false);
			expect(state.released(PenButton.Tip)).toBe(true);
			expect(state.hovering).toBe(false);
		}

		vi.mocked(canvas.releasePointerCapture).mockClear();
		pointer('pointerdown', { ...pen, buttons: 1 }, canvas);
		pointer('pointerdown', { pointerId: 2 }, canvas);
		await world.dispose();
		expect(canvas.releasePointerCapture).toHaveBeenCalledWith(9);
		expect(canvas.releasePointerCapture).toHaveBeenCalledWith(2);
	});

	it('shares pen changes in place and resets displacement after leaving the surface', () => {
		const main = Pen.create(InputEventSequence.create());
		const worker = Pen.create(InputEventSequence.create());
		main.init();
		main.attach();
		try {
			const buffer = main.drainChanges();
			assert(buffer);
			worker.applyChanges(buffer);
			pointer('pointerenter', pen);
			pointer('pointermove', { ...pen, clientY: 25, tiltX: 25, tiltY: -32 });
			main.publish();
			expect([worker.y, worker.deltaY, worker.tiltX, worker.tiltY]).toEqual([25, 2, 25, -32]);
			pointer('pointerout', pen);
			pointer('pointermove', { ...pen, clientX: 92, clientY: 82 });
			main.publish();
			expect([worker.x, worker.deltaX, worker.deltaY]).toEqual([92, 0, 0]);
			expect(main.drainChanges()).toBeUndefined();
		} finally {
			main.dispose();
		}
	});
});
