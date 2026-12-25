import { resource, type DataFromSchema, type EventStreamWriter, type ResourceChanges, type ResourceLifecycle } from '@dark-star/ecs';

import { ButtonFlag, publishButtons, recordButton, releaseButtons } from '../button-state';
import { allocateInputBuffer } from '../input-buffer';
import { InputEventSequence } from '../input-event-sequence.resource';
import { InputModifier } from '../input-modifier';

import { mouseButtonCount } from './mouse-button';
import type { MouseButton } from './mouse-button';
import { MouseEventKind, MouseInputEvent } from './mouse-input.event';

type MouseInputRow = DataFromSchema<{
	-readonly [Field in keyof typeof MouseInputEvent.schema]: typeof MouseInputEvent.schema[Field];
}>;

/**
 * Indices in the pending and published pointer views.
 *
 * @remarks
 * Position occupies the first two slots. Movement and wheel deltas follow it so
 * publication can clear all four transient values without clearing position.
 */
const Pointer = {
    X: 0,
    Y: 1,
    DeltaX: 2,
    DeltaY: 3,
    WheelX: 4,
    WheelY: 5
} as const;
/** Number of floating-point values in the pointer view. */
const pointerFieldCount = Object.keys(Pointer).length;
/** Byte offset at which the button flags begin in the published buffer. */
const pointerBytes = pointerFieldCount * Float64Array.BYTES_PER_ELEMENT;
/** Pixel equivalent used for one line of a line-mode wheel event. */
const wheelPixelsPerLine = 16;

function readMouseModifiers(event: MouseEvent): number {
	return (event.shiftKey ? InputModifier.Shift : 0)
		| (event.ctrlKey ? InputModifier.Control : 0)
		| (event.altKey ? InputModifier.Alt : 0)
		| (event.metaKey ? InputModifier.Meta : 0);
}

/**
 * Holds the published mouse position, movement, wheel deltas, and button flags.
 *
 * @remarks
 * Browser events update pending state on the main world. Publication updates
 * the pointer and button views in a single backing buffer shared with ECS workers.
 */
class MouseState implements ResourceLifecycle, ResourceChanges<ArrayBufferLike> {
    /** Published position, movement, and wheel values at the start of the backing buffer. */
    #pointer!: Float64Array;
    /** Published flag bytes immediately following the pointer values. */
    #buttons!: Uint8Array;
    /** Latest coordinates and accumulated deltas from main-thread events. */
    #pendingPointer!: Float64Array;
    /** Main-thread button states and transitions waiting for publication. */
    #pendingButtons!: Uint8Array;
    /** Snapshot buffer waiting to be sent to worker instances during initialization. */
    #initialBuffer?: ArrayBufferLike;
    /** Removes mouse, wheel, and focus listeners using their original references. */
    #detachListeners?: () => void;
    /** Whether a pointer sample arrived or previously published deltas need clearing. */
    #needsPointerPublish = false;
    /** Whether button state changed or previously published edges need clearing. */
    #needsButtonPublish = false;

	/** Reusable payloads indexed in capture order. */
	readonly #pendingEvents: MouseInputRow[] = [];
	#pendingEventCount = 0;
	readonly #nextSequence: () => number;

	constructor(nextSequence: () => number) {
		this.#nextSequence = nextSequence;
	}

    /** Latest published horizontal position in viewport CSS pixels, carried across idle ticks. */
    public get x(): number {
        return this.#pointer[Pointer.X];
    }

    /** Latest published vertical position in viewport CSS pixels, carried across idle ticks. */
    public get y(): number {
        return this.#pointer[Pointer.Y];
    }

    /** Sum of browser `movementX` values since the previous publication, or zero without movement. */
    public get deltaX(): number {
        return this.#pointer[Pointer.DeltaX];
    }

    /** Sum of browser `movementY` values since the previous publication, or zero without movement. */
    public get deltaY(): number {
        return this.#pointer[Pointer.DeltaY];
    }

    /**
     * Accumulated horizontal wheel delta in pixels for this tick.
     *
     * @remarks
     * Line-mode events use 16 pixels per line and page-mode events use the viewport
     * width per page. Pixel-mode values are accumulated directly.
     */
    public get wheelX(): number {
        return this.#pointer[Pointer.WheelX];
    }

    /**
     * Accumulated vertical wheel delta in pixels for this tick.
     *
     * @remarks
     * Line-mode events use 16 pixels per line and page-mode events use the viewport
     * height per page. Pixel-mode values are accumulated directly.
     */
    public get wheelY(): number {
        return this.#pointer[Pointer.WheelY];
    }

    /**
     * Reads the button's down state at publication.
     *
     * @param button - Button identifier from `MouseButton`.
     * @returns True while the button remains held, including ticks without new events.
     */
    public held(button: MouseButton): boolean {
        return (this.#buttons[button] & ButtonFlag.Held) !== 0;
    }

    /**
     * Reports whether the button went down at least once since the previous publication.
     *
     * @remarks A quick click can set both the press and release flags in the same tick.
     *
     * @param button - Button identifier from `MouseButton`.
     * @returns True when the current snapshot contains a press edge.
     */
    public pressed(button: MouseButton): boolean {
        return (this.#buttons[button] & ButtonFlag.Pressed) !== 0;
    }

    /**
     * Reports whether the button went up at least once since the previous publication.
     *
     * @param button - Button identifier from `MouseButton`.
     * @returns True when a mouseup event, canceled drag, or focus loss released the button.
     */
    public released(button: MouseButton): boolean {
        return (this.#buttons[button] & ButtonFlag.Released) !== 0;
    }

    /**
     * @internal
     *
     * Allocates the published buffer and the main world's pending state.
     */
    public init(): void {
        const buffer = allocateInputBuffer(pointerBytes + mouseButtonCount);
        this.applyChanges(buffer);
        this.#initialBuffer = buffer;
        this.#pendingPointer = new Float64Array(pointerFieldCount);
        this.#pendingButtons = new Uint8Array(mouseButtonCount);
    }

    /**
     * @internal
     *
     * Starts collecting mouse events after the main world initializes the resource.
     *
     * @param element - Optional surface for mouse input. Defaults to the window.
     */
    public attach(element?: HTMLElement): void {
        if (typeof window === 'undefined') {
            return;
        }

        this.#detachListeners?.();
        const view = window;
        const target: GlobalEventHandlers = element ?? view;
        let capturedPointer: number | undefined;
        const onMouseDown = (event: MouseEvent): void => {
            this.#recordButton(event, true);
        };
        const onMouseUp = (event: MouseEvent): void => {
            this.#recordButton(event, false);
        };
		/** Retains the latest coordinates and accumulates each reported movement delta. */
		const onMouseMove = (event: MouseEvent): void => {
			this.#recordPosition(event);
			const { movementX, movementY, timeStamp } = event;
			this.#pendingPointer[Pointer.DeltaX] += movementX;
			this.#pendingPointer[Pointer.DeltaY] += movementY;
			this.#queueEvent(MouseEventKind.Moved, timeStamp, 0, readMouseModifiers(event), movementX, movementY);
		};
		/** Converts line or page deltas to pixels before adding them to the pending totals. */
		const onWheel = (event: WheelEvent): void => {
			if (element) {
				event.preventDefault();
			}
			this.#recordPosition(event);
			const mode = event.deltaMode;
			let scaleX = 1;
			let scaleY = 1;
			if (mode === WheelEvent.DOM_DELTA_LINE) {
				scaleX = scaleY = wheelPixelsPerLine;
			} else if (mode === WheelEvent.DOM_DELTA_PAGE) {
				scaleX = view.innerWidth;
				scaleY = view.innerHeight;
			}
			const deltaX = event.deltaX * scaleX;
			const deltaY = event.deltaY * scaleY;
			this.#pendingPointer[Pointer.WheelX] += deltaX;
			this.#pendingPointer[Pointer.WheelY] += deltaY;
			this.#queueEvent(MouseEventKind.Scrolled, event.timeStamp, 0, readMouseModifiers(event), deltaX, deltaY);
		};
		const releaseCapture = (): void => {
			const pointer = capturedPointer;
			capturedPointer = undefined;
			if (pointer !== undefined && element?.hasPointerCapture(pointer)) {
				element.releasePointerCapture(pointer);
			}
		};
		/** Ends the interaction and clears held state before any later mouseup. */
		const cancelInteraction = (event: Event): void => {
			if (releaseButtons(this.#pendingButtons)) {
				this.#needsButtonPublish = true;
			}
			this.#queueEvent(MouseEventKind.Canceled, event.timeStamp, 0, 0);
			releaseCapture();
		};
		/** Capture a real mouse drag while retaining mouse events for every button edge. */
		const onPointerDown = (event: PointerEvent): void => {
			if (element && event.pointerType === 'mouse' && event.isTrusted) {
				element.setPointerCapture(event.pointerId);
				capturedPointer = event.pointerId;
			}
		};
		/** Marks normal completion before the browser implicitly releases capture. */
		const onPointerUp = (event: PointerEvent): void => {
			if (capturedPointer === event.pointerId) {
				capturedPointer = undefined;
			}
		};
		const onPointerCancel = (event: PointerEvent): void => {
			if (event.pointerType === 'mouse') {
				cancelInteraction(event);
			}
		};
		/** Queues the coordinates and modifiers reported when the mouse leaves the input element. */
		const onPointerLeave = (event: PointerEvent): void => {
			if (event.pointerType === 'mouse') {
				this.#recordPosition(event);
				this.#queueEvent(MouseEventKind.LeftTarget, event.timeStamp, 0, readMouseModifiers(event));
			}
		};
		const onLostPointerCapture = (event: PointerEvent): void => {
			if (capturedPointer === event.pointerId) {
				cancelInteraction(event);
			}
		};

        this.#detachListeners = () => {
            target.removeEventListener('mousedown', onMouseDown);
            target.removeEventListener('mouseup', onMouseUp);
            target.removeEventListener('mousemove', onMouseMove);
            target.removeEventListener('wheel', onWheel);
            target.removeEventListener('pointercancel', onPointerCancel);
            view.removeEventListener('blur', cancelInteraction);
            element?.removeEventListener('pointerdown', onPointerDown);
            element?.removeEventListener('pointerup', onPointerUp);
            element?.removeEventListener('pointerleave', onPointerLeave);
            element?.removeEventListener('lostpointercapture', onLostPointerCapture);
            releaseCapture();
        };
        target.addEventListener('mousedown', onMouseDown);
        target.addEventListener('mouseup', onMouseUp);
        target.addEventListener('mousemove', onMouseMove);
        target.addEventListener('wheel', onWheel, { passive: element === undefined });
        target.addEventListener('pointercancel', onPointerCancel);
        view.addEventListener('blur', cancelInteraction);
        element?.addEventListener('pointerdown', onPointerDown);
        element?.addEventListener('pointerup', onPointerUp);
        element?.addEventListener('pointerleave', onPointerLeave);
        element?.addEventListener('lostpointercapture', onLostPointerCapture);
    }

    /**
     * @internal
     *
     * Hands the combined pointer and button buffer to the ECS resource synchronizer once.
     *
     * @returns The initial buffer, or undefined after it has been drained.
     */
    public drainChanges(): ArrayBufferLike | undefined {
        const buffer = this.#initialBuffer;
        this.#initialBuffer = undefined;
        return buffer;
    }

    /**
     * @internal
     *
     * Creates the pointer and button views over the published mouse state.
     *
     * @param buffer - Backing buffer with pointer values first and button flag bytes after them.
     */
    public applyChanges(buffer: ArrayBufferLike): void {
        this.#pointer = new Float64Array(buffer, 0, pointerFieldCount);
        this.#buttons = new Uint8Array(buffer, pointerBytes, mouseButtonCount);
    }

    /**
     * @internal
     *
     * Detaches the DOM listeners, if this instance attached them.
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
     * Publishes each pending mouse view that has an update or a transient value to clear.
     *
     * @remarks
     * Pointer coordinates and held buttons carry forward. Published movement, wheel
     * deltas, and button edges last for one tick, then the next publication replaces
     * them with new input or clears them.
     */
    public publish(): void {
        if (this.#needsButtonPublish) {
            this.#needsButtonPublish = publishButtons(this.#pendingButtons, this.#buttons);
        }

        if (this.#needsPointerPublish) {
            const pending = this.#pendingPointer;
            this.#pointer.set(pending);
            this.#needsPointerPublish =
                pending[Pointer.DeltaX] !== 0 ||
                pending[Pointer.DeltaY] !== 0 ||
                pending[Pointer.WheelX] !== 0 ||
                pending[Pointer.WheelY] !== 0;
            pending.fill(0, Pointer.DeltaX);
        }
    }

	/**
	 * @internal
	 *
	 * Replaces the previous tick's records with captured mouse events.
	 */
	public publishEvents(events: EventStreamWriter<typeof MouseInputEvent.schema>): void {
		events.clear();
		const pending = this.#pendingEvents;
		const count = this.#pendingEventCount;
		for (let index = 0; index < count; index++) {
			events.emit(pending[index]);
		}
		this.#pendingEventCount = 0;
	}

    /**
     * Records the newest viewport coordinates for the next snapshot.
     *
     * @param event - Mouse or wheel event supplying the coordinates.
     */
    #recordPosition(event: MouseEvent): void {
        this.#pendingPointer[Pointer.X] = event.clientX;
        this.#pendingPointer[Pointer.Y] = event.clientY;
        this.#needsPointerPublish = true;
    }

    /**
     * Records a click's coordinates and updates the pending flags for a supported button.
     *
     * @param event - Mouse event supplying the coordinates and button identifier.
     * @param down - Whether the event puts the button in the down state.
     */
	#recordButton(event: MouseEvent, down: boolean): void {
		this.#recordPosition(event);
		const button = event.button;
		if (
			button >= 0 &&
			button < mouseButtonCount &&
			recordButton(this.#pendingButtons, button, down)
		) {
			this.#needsButtonPublish = true;
			this.#queueEvent(
				down ? MouseEventKind.Pressed : MouseEventKind.Released,
				event.timeStamp,
				button,
				readMouseModifiers(event)
			);
		}
	}

	#queueEvent(kind: MouseEventKind, timestamp: number, button: number, modifiers: number, deltaX = 0, deltaY = 0): void {
		const index = this.#pendingEventCount++;
		const row = this.#pendingEvents[index] ??= {
			kind: 0, button: 0, modifiers: 0, x: 0, y: 0, deltaX: 0, deltaY: 0, timestamp: 0, sequence: 0
		};
		const pointer = this.#pendingPointer;
		row.kind = kind;
		row.button = button;
		row.modifiers = modifiers;
		row.x = pointer[Pointer.X];
		row.y = pointer[Pointer.Y];
		row.deltaX = deltaX;
		row.deltaY = deltaY;
		row.timestamp = timestamp;
		row.sequence = this.#nextSequence();
	}
}

/**
 * Provides the tick snapshot of mouse buttons, position, movement, and wheel input.
 *
 * @remarks
 * Install `BrowserMouse()` or `BrowserInput()`, then use `read(Mouse)` in systems
 * on the main thread or ECS workers. Position is the latest sample. Motion and
 * wheel deltas accumulate between publications, and every reader sees the same
 * accumulated values for the tick.
 *
 * @inlineType MouseState
 */
export const Mouse = resource(
	[InputEventSequence],
	(nextSequence) => new MouseState(nextSequence),
	{ mainThreadOnly: false }
);
