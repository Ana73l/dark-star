import { resource } from '@dark-star/ecs';
import type { ResourceChanges, ResourceDescriptor, ResourceLifecycle } from '@dark-star/ecs';

import { ButtonFlag, publishButtons, recordButton, releaseButtons } from '../button-state';
import { allocateInputBuffer } from '../input-buffer';
import { keyboardKeyCount, keyboardKeyFromCode } from './keyboard-key';
import type { KeyboardKey } from './keyboard-key';

/**
 * Holds the published state of each physical key for the current ECS tick.
 *
 * @remarks
 * The main-world instance collects window events in a pending buffer. The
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
     * @returns True when a keyup event or window focus loss released the key.
     */
    public released(key: KeyboardKey): boolean {
        return (this.#keys[key] & ButtonFlag.Released) !== 0;
    }

    /**
     * Allocates one flag byte per key in each buffer and attaches the window listeners.
     *
     * @remarks
     * The main world calls this hook. In a host without a window, the buffers provide
     * an empty keyboard snapshot.
     *
     * @internal
     */
    public init(): void {
        const buffer = allocateInputBuffer(keyboardKeyCount);
        this.applyChanges(buffer);
        this.#initialBuffer = buffer;
        this.#pending = new Uint8Array(keyboardKeyCount);

        if (typeof window === 'undefined') {
            return;
        }

        const target = window;
        /** Records the first keydown in a press and ignores repeated keydown events. */
        const onKeyDown = (event: KeyboardEvent): void => {
            if (!event.repeat) {
                this.#record(event.code, true);
            }
        };
        const onKeyUp = (event: KeyboardEvent): void => {
            this.#record(event.code, false);
        };
        /** Releases held keys on blur even when the window misses their keyup events. */
        const onBlur = (): void => {
            if (releaseButtons(this.#pending)) {
                this.#needsPublish = true;
            }
        };

        this.#detachListeners = () => {
            target.removeEventListener('keydown', onKeyDown);
            target.removeEventListener('keyup', onKeyUp);
            target.removeEventListener('blur', onBlur);
        };
        target.addEventListener('keydown', onKeyDown);
        target.addEventListener('keyup', onKeyUp);
        target.addEventListener('blur', onBlur);
    }

    /**
     * Hands the snapshot buffer to the ECS resource synchronizer once.
     *
     * @returns The initial buffer, or undefined after it has been drained.
     * @internal
     */
    public drainChanges(): ArrayBufferLike | undefined {
        const buffer = this.#initialBuffer;
        this.#initialBuffer = undefined;
        return buffer;
    }

    /**
     * Creates a typed view over the published keyboard state.
     *
     * @param buffer - Backing buffer holding one flag byte per key ID.
     * @internal
     */
    public applyChanges(buffer: ArrayBufferLike): void {
        this.#keys = new Uint8Array(buffer);
    }

    /**
     * Detaches the DOM listeners, if this instance attached them.
     *
     * @internal
     */
    public dispose(): void {
        this.#detachListeners?.();
        this.#detachListeners = undefined;
    }

    /**
     * Updates the published snapshot from the main thread.
     *
     * @remarks
     * Held flags carry forward. Published press and release flags schedule another
     * update on the next tick to expire those transitions, even if input is idle.
     *
     * @internal
     */
    public publish(): void {
        if (this.#needsPublish) {
            this.#needsPublish = publishButtons(this.#pending, this.#keys);
        }
    }

    /**
     * Resolves a browser key code and records a transition for the next tick.
     *
     * @param code - The physical key code supplied by the browser.
     * @param down - Whether the event puts the key in the down state.
     */
    #record(code: string, down: boolean): void {
        const key = keyboardKeyFromCode(code);
        if (key !== undefined && recordButton(this.#pending, key, down)) {
            this.#needsPublish = true;
        }
    }
}

/**
 * Provides held, pressed, and released state for physical keyboard keys.
 *
 * @remarks
 * Register `BrowserKeyboard` or `BrowserInput`, then use `read(Keyboard)` in
 * systems on the main thread or ECS workers. Each reader sees the same snapshot
 * for that tick. Reading a press or release leaves the transition available to
 * other systems throughout the tick.
 */
export const Keyboard = resource(() => new KeyboardState(), { mainThreadOnly: false });
