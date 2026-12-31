/**
 * Bit flags stored together in one byte per key, mouse button or pen button.
 *
 * @remarks
 * The held bit represents the latest state. The press and release bits record
 * transitions independently, so a press followed by a release before publication
 * sets both transition bits and clears the held bit.
 */
export const ButtonFlag = {
	/** The key or button is currently down. */
	Held: 1 << 0,
	/** At least one up-to-down transition occurred during the sampling interval. */
	Pressed: 1 << 1,
	/** At least one down-to-up transition occurred during the sampling interval. */
	Released: 1 << 2
} as const;

/**
 * @internal
 *
 * Checks whether a pointermove only changed the buttons. Browsers can report
 * new viewport coordinates with zero movement deltas, while relative motion
 * can leave the viewport position unchanged under pointer lock.
 *
 * @param event - Pointer sample carrying a button change.
 * @param x - Previous horizontal position in viewport CSS pixels.
 * @param y - Previous vertical position in viewport CSS pixels.
 * @returns Whether both the position and relative motion indicate a stationary pointer.
 */
export const isStationaryButtonChange = (event: PointerEvent, x: number, y: number): boolean =>
	!event.movementX && !event.movementY && event.clientX === x && event.clientY === y;

/**
 * Records a key or button transition in the main thread's pending state.
 *
 * @remarks
 * A repeated event with the same held state leaves the byte alone. A transition
 * updates the held bit and preserves any edge already recorded in the interval.
 *
 * @param pending - Pending flag bytes indexed by key or button ID.
 * @param button - Valid index into `pending`.
 * @param down - Whether the event puts the key or button in the down state.
 * @returns Whether the held state changed and needs to be published.
 */
export const recordButton = (pending: Uint8Array, button: number, down: boolean): boolean => {
	const flags = pending[button];
	const wasHeld = (flags & ButtonFlag.Held) !== 0;
	if (down === wasHeld) {
		return false;
	}

	pending[button] = down
		? flags | ButtonFlag.Held | ButtonFlag.Pressed
		: (flags & ~ButtonFlag.Held) | ButtonFlag.Released;
	return true;
};

/**
 * Clears each held key or button and records its pending release edge.
 *
 * @remarks
 * The pending release edges give the next tick the same transition it would
 * receive from a physical release. Press edges already recorded are retained.
 *
 * @param pending - Pending flag bytes for one device.
 * @param onReleased - Optional callback for each previously held key or button.
 * @returns Whether any held key or button was released.
 */
export const releaseButtons = (pending: Uint8Array, onReleased?: (button: number) => void): boolean => {
	let changed = false;
	const count = pending.length;
	for (let button = 0; button < count; button++) {
		if (recordButton(pending, button, false)) {
			changed = true;
			onReleased?.(button);
		}
	}
	return changed;
};

/**
 * Publishes the pending flag bytes and prepares them for the next sampling interval.
 *
 * @remarks
 * The snapshot receives all three flags. The same pass clears the transition bits
 * from the pending bytes and keeps the held bits available for future events.
 *
 * @param pending - Main-thread flag bytes to publish and clear in place.
 * @param snapshot - Published flag bytes with the same length and layout as `pending`.
 * @returns Whether the snapshot contains transition bits that must expire on the next tick.
 */
export const publishButtons = (pending: Uint8Array, snapshot: Uint8Array): boolean => {
	let flags = 0;
	const count = pending.length;
	for (let button = 0; button < count; button++) {
		const state = pending[button];
		snapshot[button] = state;
		pending[button] = state & ButtonFlag.Held;
		flags |= state;
	}
	return (flags & (ButtonFlag.Pressed | ButtonFlag.Released)) !== 0;
};
