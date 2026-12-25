import { resource, type DataFromSchema, type EventStreamWriter, type ResourceChanges, type ResourceLifecycle } from '@dark-star/ecs';

import { ButtonFlag, publishButtons, recordButton, releaseButtons } from '../button-state';
import { allocateInputBuffer } from '../input-buffer';
import { InputEventSequence } from '../input-event-sequence.resource';

import { KeyboardEventKind, KeyboardInputEvent } from './keyboard-input.event';
import { keyboardKeyCount, keyboardKeyFromCode } from './keyboard-key';
import type { KeyboardKey } from './keyboard-key';

type KeyboardInputRow = DataFromSchema<{
	-readonly [Field in keyof typeof KeyboardInputEvent.schema]: typeof KeyboardInputEvent.schema[Field];
}>;

/**
 * Holds the published state of each physical key for the current ECS tick.
 *
 * @remarks
 * The main-world instance collects browser events in a pending buffer. The
 * keyboard publisher copies changes into the snapshot, which ECS workers view
 * through the backing buffer they receive during initialization.
 */
class KeyboardState implements ResourceLifecycle, ResourceChanges<ArrayBufferLike> {
    /** Published flag bytes indexed by physical key ID. */
    #keys!: Uint8Array;
    /** Main-thread held state and transitions accumulated from DOM events. */
    #pending!: Uint8Array;
    /** Snapshot buffer waiting to be sent to worker instances during initialization. */
    #initialBuffer?: ArrayBufferLike;
    /** Removes the keyboard and focus listeners using the references used to attach them. */
    #detachListeners?: () => void;
    /** Whether pending input changed or the published snapshot still contains one-tick edges. */
    #needsPublish = false;

	/** Reusable payloads indexed in capture order. */
	readonly #pendingEvents: KeyboardInputRow[] = [];
	#pendingEventCount = 0;
	readonly #nextSequence: () => number;

	constructor(nextSequence: () => number) {
		this.#nextSequence = nextSequence;
	}

    /**
     * Reads the key's down state at publication.
     *
     * @param key - Physical key from `KeyboardKey`.
     * @returns True while the key remains held, including ticks without new events.
     */
    public held(key: KeyboardKey): boolean {
        return (this.#keys[key] & ButtonFlag.Held) !== 0;
    }

    /**
     * Reports whether the key went down at least once since the previous publication.
     *
     * @remarks
     * Browser auto-repeat is ignored. A key pressed and released within the same
     * interval reports both transitions, with `held` reflecting the final state.
     *
     * @param key - Physical key from `KeyboardKey`.
     * @returns True when the current snapshot contains a press edge.
     */
    public pressed(key: KeyboardKey): boolean {
        return (this.#keys[key] & ButtonFlag.Pressed) !== 0;
    }

    /**
     * Reports whether the key went up at least once since the previous publication.
     *
     * @param key - Physical key from `KeyboardKey`.
     * @returns True when a keyup event or focus loss released the key.
     */
    public released(key: KeyboardKey): boolean {
        return (this.#keys[key] & ButtonFlag.Released) !== 0;
    }

    /**
     * @internal
     *
     * Allocates one flag byte per key in the pending and published buffers.
     */
    public init(): void {
        const buffer = allocateInputBuffer(keyboardKeyCount);
        this.applyChanges(buffer);
        this.#initialBuffer = buffer;
        this.#pending = new Uint8Array(keyboardKeyCount);
    }

    /**
     * @internal
     *
     * Starts collecting keyboard events after the main world initializes the resource.
     *
     * @param element - Optional focused surface for key events. Defaults to the window.
     */
    public attach(element?: HTMLElement): void {
        if (typeof window === 'undefined') {
            return;
        }

        this.#detachListeners?.();
        const view = window;
        const target: GlobalEventHandlers = element ?? view;
		/** Records the first keydown in a press and ignores repeated keydown events. */
		const onKeyDown = (event: KeyboardEvent): void => {
			if (!event.repeat) {
				this.#record(event.code, true, event.timeStamp);
			}
		};
		const onKeyUp = (event: KeyboardEvent): void => {
			this.#record(event.code, false, event.timeStamp);
		};
		/** Releases held keys when the surface stops receiving keyup events. */
		const releaseKeys = (event: Event): void => {
			const timestamp = event.timeStamp;
			if (releaseButtons(this.#pending, (key) => this.#queueEvent(KeyboardEventKind.Released, key, timestamp))) {
				this.#needsPublish = true;
			}
		};
		const onFocusOut = (event: FocusEvent): void => {
			const next = event.relatedTarget;
			if (!(next instanceof Node) || !element?.contains(next)) {
				releaseKeys(event);
			}
		};

        this.#detachListeners = () => {
            target.removeEventListener('keydown', onKeyDown);
            target.removeEventListener('keyup', onKeyUp);
            view.removeEventListener('blur', releaseKeys);
            element?.removeEventListener('focusout', onFocusOut);
        };
        target.addEventListener('keydown', onKeyDown);
        target.addEventListener('keyup', onKeyUp);
        view.addEventListener('blur', releaseKeys);
        element?.addEventListener('focusout', onFocusOut);
    }

    /**
     * @internal
     *
     * Hands the snapshot buffer to the ECS resource synchronizer once.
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
     * Creates a typed view over the published keyboard state.
     *
     * @param buffer - Backing buffer holding one flag byte per key ID.
     */
    public applyChanges(buffer: ArrayBufferLike): void {
        this.#keys = new Uint8Array(buffer);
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
     * Updates the published snapshot from the main thread.
     *
     * @remarks
     * Held flags carry forward. Published press and release flags schedule another
     * update on the next tick to expire those transitions, even if input is idle.
     */
    public publish(): void {
        if (this.#needsPublish) {
            this.#needsPublish = publishButtons(this.#pending, this.#keys);
        }
    }

	/**
	 * @internal
	 *
	 * Replaces the previous tick's records with captured key transitions.
	 */
	public publishEvents(events: EventStreamWriter<typeof KeyboardInputEvent.schema>): void {
		events.clear();
		const pending = this.#pendingEvents;
		const count = this.#pendingEventCount;
		for (let index = 0; index < count; index++) {
			events.emit(pending[index]);
		}
		this.#pendingEventCount = 0;
	}

	/**
	 * Resolves a browser key code and records a transition for the next tick.
	 *
	 * @param code - The physical key code supplied by the browser.
	 * @param down - Whether the event puts the key in the down state.
	 * @param timestamp - Browser event time in milliseconds.
	 */
	#record(code: string, down: boolean, timestamp: number): void {
		const key = keyboardKeyFromCode(code);
		if (key !== undefined && recordButton(this.#pending, key, down)) {
			this.#needsPublish = true;
			this.#queueEvent(down ? KeyboardEventKind.Pressed : KeyboardEventKind.Released, key, timestamp);
		}
	}

	#queueEvent(kind: KeyboardEventKind, key: number, timestamp: number): void {
		const index = this.#pendingEventCount++;
		const row = this.#pendingEvents[index] ??= { kind: 0, key: 0, timestamp: 0, sequence: 0 };
		row.kind = kind;
		row.key = key;
		row.timestamp = timestamp;
		row.sequence = this.#nextSequence();
	}
}

/**
 * Provides held, pressed, and released state for physical keyboard keys.
 *
 * @remarks
 * Install `BrowserKeyboard()` or `BrowserInput()`, then use `read(Keyboard)` in
 * systems on the main thread or ECS workers. Each reader sees the same snapshot
 * for that tick. Reading a press or release leaves the transition available to
 * other systems throughout the tick.
 *
 * @inlineType KeyboardState
 */
export const Keyboard = resource(
	[InputEventSequence],
	(nextSequence) => new KeyboardState(nextSequence),
	{ mainThreadOnly: false }
);
