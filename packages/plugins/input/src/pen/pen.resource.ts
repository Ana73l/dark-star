import {
	resource, type DataFromSchema, type EventStreamWriter, type ResourceChanges, type ResourceLifecycle
} from '@dark-star/ecs';

import { ButtonFlag, isStationaryButtonChange, publishButtons, recordButton, releaseButtons } from '../button-state';
import { allocateInputBuffer } from '../input-buffer';
import { InputEventSequence } from '../input-event-sequence.resource';
import { readModifiers } from '../input-modifier';

import { PenButton, penButtonMasks } from './pen-button';
import { PenEventKind, PenInputEvent } from './pen-input.event';

type PenInputRow = DataFromSchema<{
	-readonly [Field in keyof typeof PenInputEvent.schema]: typeof PenInputEvent.schema[Field];
}>;

/** Slots in the pending and published samples. The button flags follow the sample. */
const Sample = {
	X: 0,
	Y: 1,
	DeltaX: 2,
	DeltaY: 3,
	Pressure: 4,
	TiltX: 5,
	TiltY: 6,
	Hovering: 7
} as const;

const sampleLength = Object.keys(Sample).length;
const sampleBytes = sampleLength * Float64Array.BYTES_PER_ELEMENT;
const buttonCount = penButtonMasks.length;
const contactMask = penButtonMasks[PenButton.Tip] | penButtonMasks[PenButton.Eraser];

/**
 * Collects primary pen samples in the main world. Workers read the last
 * published sample and button flags through the same shared buffer.
 */
class PenState implements ResourceLifecycle, ResourceChanges<ArrayBufferLike> {
	readonly #nextSequence: () => number;
	/** Reusable payloads indexed in capture order. */
	readonly #pendingEvents: PenInputRow[] = [];
	#pendingEventCount = 0;

	/** The browser writes only to pending storage between publications. */
	#pending!: Float64Array;
	#pendingButtons!: Uint8Array;
	#needsPublish = false;
	#inRange = false;
	/** Only a press on this surface can begin tracking a set of held buttons. */
	#heldMask = 0;
	#detachListeners?: () => void;

	/** The published sample and flags share a single allocation with workers. */
	#sample!: Float64Array;
	#buttons!: Uint8Array;
	#initialBuffer?: ArrayBufferLike;

	constructor(nextSequence: () => number) {
		this.#nextSequence = nextSequence;
	}

	/** Latest horizontal position in viewport CSS pixels. */
	public get x(): number {
		return this.#sample[Sample.X];
	}

	/** Latest vertical position in viewport CSS pixels. */
	public get y(): number {
		return this.#sample[Sample.Y];
	}

	/** Horizontal displacement in CSS pixels since the last publication. */
	public get deltaX(): number {
		return this.#sample[Sample.DeltaX];
	}

	/** Vertical displacement in CSS pixels since the last publication. */
	public get deltaY(): number {
		return this.#sample[Sample.DeltaY];
	}

	/**
	 * Latest normalized pressure from zero to one. A browser without a
	 * pressure sensor can report a fixed value while a button is held.
	 */
	public get pressure(): number {
		return this.#sample[Sample.Pressure];
	}

	/** Tilt toward the right in degrees from -90 to 90, or zero when unavailable. */
	public get tiltX(): number {
		return this.#sample[Sample.TiltX];
	}

	/** Tilt toward the bottom in degrees from -90 to 90, or zero when unavailable. */
	public get tiltY(): number {
		return this.#sample[Sample.TiltY];
	}

	/** Whether the pen is in range with neither tip nor eraser touching the surface. */
	public get hovering(): boolean {
		return this.#sample[Sample.Hovering] !== 0;
	}

	/**
	 * Reads the current state of a pen control.
	 *
	 * @param button - Tip, barrel or eraser identifier from `PenButton`.
	 * @returns True while the control remains down, including ticks without new samples.
	 */
	public held(button: PenButton): boolean {
		return (this.#buttons[button] & ButtonFlag.Held) !== 0;
	}

	/**
	 * Checks for a press since the previous publication.
	 *
	 * @param button - Pen control to inspect.
	 * @returns True even if the control was released again in the same tick.
	 */
	public pressed(button: PenButton): boolean {
		return (this.#buttons[button] & ButtonFlag.Pressed) !== 0;
	}

	/**
	 * Checks for a release since the previous publication.
	 *
	 * @param button - Pen control to inspect.
	 * @returns True after a physical release or an interruption that cleared this control.
	 */
	public released(button: PenButton): boolean {
		return (this.#buttons[button] & ButtonFlag.Released) !== 0;
	}

	/**
	 * @internal
	 *
	 * Allocates pending storage on the main thread and a snapshot for all readers.
	 */
	public init(): void {
		const buffer = allocateInputBuffer(sampleBytes + buttonCount);
		this.applyChanges(buffer);
		this.#initialBuffer = buffer;
		this.#pending = new Float64Array(sampleLength);
		this.#pendingButtons = new Uint8Array(buttonCount);
	}

	/**
	 * @internal
	 *
	 * Collects the primary pen's hover samples, strokes and button transitions.
	 * Capture keeps a stroke on the configured element until its final release.
	 *
	 * @param element - Optional input surface. Defaults to the browser window.
	 */
	public attach(element?: HTMLElement): void {
		if (typeof window === 'undefined') {
			return;
		}

		this.#detachListeners?.();
		const view = window;
		const target: GlobalEventHandlers = element ?? view;
		let capturedPointer: number | undefined;

		const releaseCapture = (): void => {
			const pointer = capturedPointer;
			capturedPointer = undefined;
			if (pointer !== undefined && element?.hasPointerCapture(pointer)) {
				element.releasePointerCapture(pointer);
			}
		};

		const onPointerEnter = (event: PointerEvent): void => {
			if (event.pointerType === 'pen' && event.isPrimary && !this.#inRange) {
				this.#recordSample(event);
			}
		};

		const onPointerDown = (event: PointerEvent): void => {
			if (event.pointerType !== 'pen' || !event.isPrimary) {
				return;
			}

			if (element && event.isTrusted) {
				element.setPointerCapture(event.pointerId);
				capturedPointer = event.pointerId;
			}

			this.#recordSample(event);
			this.#recordButtons(event);
		};

		const onPointerMove = (event: PointerEvent): void => {
			if (event.pointerType !== 'pen' || !event.isPrimary) {
				return;
			}

			// Only pointerdown starts an interaction. A move can still report
			// depressed buttons after capture loss or window blur.
			const buttonsChanged = this.#heldMask !== 0 && this.#heldMask !== event.buttons;
			const stationary = buttonsChanged && isStationaryButtonChange(
				event, this.#pending[Sample.X], this.#pending[Sample.Y]
			);

			this.#recordSample(event);
			if (buttonsChanged) {
				const changed = this.#recordButtons(event);
				if (changed && stationary) {
					return;
				}
			}

			this.#queueEvent(PenEventKind.Moved, event.timeStamp, readModifiers(event));
		};

		const onPointerUp = (event: PointerEvent): void => {
			if (event.pointerType !== 'pen' || !event.isPrimary || (!this.#heldMask && !this.#inRange)) {
				return;
			}

			// A pen that moved back onto the surface can resume hovering on
			// release even if the original stroke was canceled.
			capturedPointer = undefined;
			this.#recordSample(event);
			if (this.#heldMask) {
				this.#recordButtons(event);
			}
		};

		const onPointerLeave = (event: PointerEvent): void => {
			if (event.pointerType !== 'pen' || !event.isPrimary || !this.#inRange) {
				return;
			}

			// A boundary event supplies the leave position, not a movement sample.
			this.#pending[Sample.X] = event.clientX;
			this.#pending[Sample.Y] = event.clientY;
			this.#endHover();
			this.#queueEvent(PenEventKind.LeftTarget, event.timeStamp, readModifiers(event));
		};

		/** A window target also receives pointerout when crossing between its descendants. */
		const onPointerOut = (event: PointerEvent): void => {
			if (!event.relatedTarget) {
				onPointerLeave(event);
			}
		};

		const cancelInteraction = (event: Event): void => {
			if (this.#inRange || this.#heldMask) {
				this.#endHover();
				this.#heldMask = 0;
				releaseButtons(this.#pendingButtons);
				this.#queueEvent(PenEventKind.Canceled, event.timeStamp, 0);
				releaseCapture();
			}
		};

		const onPointerCancel = (event: PointerEvent): void => {
			if (event.pointerType === 'pen' && event.isPrimary) {
				cancelInteraction(event);
			}
		};

		const onLostPointerCapture = (event: PointerEvent): void => {
			if (event.pointerType === 'pen' && capturedPointer === event.pointerId) {
				cancelInteraction(event);
			}
		};

		this.#detachListeners = () => {
			target.removeEventListener('pointerenter', onPointerEnter);
			target.removeEventListener('pointerdown', onPointerDown);
			target.removeEventListener('pointermove', onPointerMove);
			target.removeEventListener('pointerup', onPointerUp);
			target.removeEventListener('pointerleave', onPointerLeave);
			target.removeEventListener('pointercancel', onPointerCancel);
			element?.removeEventListener('lostpointercapture', onLostPointerCapture);
			view.removeEventListener('blur', cancelInteraction);
			if (!element) {
				view.removeEventListener('pointerout', onPointerOut);
			}
			releaseCapture();
		};

		target.addEventListener('pointerenter', onPointerEnter);
		target.addEventListener('pointerdown', onPointerDown);
		target.addEventListener('pointermove', onPointerMove);
		target.addEventListener('pointerup', onPointerUp);
		target.addEventListener('pointerleave', onPointerLeave);
		target.addEventListener('pointercancel', onPointerCancel);
		element?.addEventListener('lostpointercapture', onLostPointerCapture);
		view.addEventListener('blur', cancelInteraction);
		if (!element) {
			view.addEventListener('pointerout', onPointerOut);
		}
	}

	/**
	 * @internal
	 *
	 * Shares the published sample buffer once during world initialization.
	 */
	public drainChanges(): ArrayBufferLike | undefined {
		const buffer = this.#initialBuffer;
		this.#initialBuffer = undefined;
		return buffer;
	}

	/**
	 * @internal
	 *
	 * Binds the sample and button views without copying their contents.
	 *
	 * @param buffer - Snapshot allocated by the main world.
	 */
	public applyChanges(buffer: ArrayBufferLike): void {
		this.#sample = new Float64Array(buffer, 0, sampleLength);
		this.#buttons = new Uint8Array(buffer, sampleBytes, buttonCount);
	}

	/**
	 * @internal
	 *
	 * Disconnects the input surface and releases any active capture.
	 */
	public dispose(): void {
		this.#detachListeners?.();
		this.#detachListeners = undefined;
		this.#pendingEvents.length = 0;
		this.#pendingEventCount = 0;
	}

	/**
	 * @internal
	 *
	 * Publishes the latest pen sample and all button edges. The following
	 * tick clears deltas and edges even when the pen stays still.
	 */
	public publish(): void {
		if (!this.#needsPublish) {
			return;
		}

		const pending = this.#pending;
		this.#sample.set(pending);
		this.#needsPublish = publishButtons(this.#pendingButtons, this.#buttons)
			|| pending[Sample.DeltaX] !== 0 || pending[Sample.DeltaY] !== 0;
		pending[Sample.DeltaX] = pending[Sample.DeltaY] = 0;
	}

	/**
	 * @internal
	 *
	 * Replaces the previous tick's records with captured samples in browser order.
	 */
	public publishEvents(events: EventStreamWriter<typeof PenInputEvent.schema>): void {
		events.clear();
		const pending = this.#pendingEvents;
		const count = this.#pendingEventCount;
		for (let index = 0; index < count; index++) {
			events.emit(pending[index]);
		}
		this.#pendingEventCount = 0;
	}

	/**
	 * @private
	 *
	 * Tracks displacement only between consecutive samples in range. Returning
	 * to the surface establishes a new origin without a jump from the old one.
	 */
	#recordSample(event: PointerEvent): void {
		const pending = this.#pending;
		if (this.#inRange) {
			pending[Sample.DeltaX] += event.clientX - pending[Sample.X];
			pending[Sample.DeltaY] += event.clientY - pending[Sample.Y];
		}

		pending[Sample.X] = event.clientX;
		pending[Sample.Y] = event.clientY;
		pending[Sample.Pressure] = event.pressure;
		pending[Sample.TiltX] = event.tiltX;
		pending[Sample.TiltY] = event.tiltY;
		pending[Sample.Hovering] = Number((event.buttons & contactMask) === 0);
		this.#inRange = true;
		this.#needsPublish = true;
	}

	/**
	 * @private
	 *
	 * Records each button transition within an active interaction. Pressing the
	 * barrel button during a stroke can produce a pointermove. Queue its button
	 * changes first so a following movement sample sees the new button state.
	 *
	 * @returns Whether a tracked button changed state.
	 */
	#recordButtons(event: PointerEvent): boolean {
		this.#heldMask = event.buttons;
		let changed = false;
		for (let button = 0; button < buttonCount; button++) {
			const down = (event.buttons & penButtonMasks[button]) !== 0;
			if (recordButton(this.#pendingButtons, button, down)) {
				this.#queueEvent(
					down ? PenEventKind.Pressed : PenEventKind.Released,
					event.timeStamp,
					readModifiers(event),
					button
				);
				changed = true;
			}
		}
		return changed;
	}

	/**
	 * @private
	 *
	 * Keeps the final position and tilt while clearing surface interaction.
	 */
	#endHover(): void {
		this.#inRange = false;
		this.#pending[Sample.Hovering] = 0;
		this.#pending[Sample.Pressure] = 0;
		this.#needsPublish = true;
	}

	/**
	 * @private
	 *
	 * Preserves each sample's own pressure and angle before later samples
	 * overwrite the pending snapshot. Rows are reused across ticks.
	 */
	#queueEvent(kind: PenEventKind, timestamp: number, modifiers: number, button = 0): void {
		const index = this.#pendingEventCount++;
		const row = this.#pendingEvents[index] ??= {
			kind: 0, button: 0, x: 0, y: 0, pressure: 0, tiltX: 0, tiltY: 0, modifiers: 0, timestamp: 0, sequence: 0
		};

		const pending = this.#pending;
		row.kind = kind;
		row.button = button;
		row.x = pending[Sample.X];
		row.y = pending[Sample.Y];
		row.pressure = pending[Sample.Pressure];
		row.tiltX = pending[Sample.TiltX];
		row.tiltY = pending[Sample.TiltY];
		row.modifiers = modifiers;
		row.timestamp = timestamp;
		row.sequence = this.#nextSequence();
	}
}

/**
 * Primary pen position, pressure, tilt, hover and buttons for the current tick.
 *
 * @remarks
 * Install `BrowserPen()` or `BrowserInput()` and declare `read(Pen)` on main-thread
 * or worker systems. Use {@link PenInputEvent} for individual stroke samples
 * and to distinguish physical release from cancellation.
 *
 * @inlineType PenState
 */
export const Pen = resource(
	[InputEventSequence],
	(nextSequence) => new PenState(nextSequence),
	{ mainThreadOnly: false }
);
