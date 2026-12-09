import { event, f64, u8, u16 } from '@dark-star/ecs';

/** Transitions recorded for a physical key. */
export const KeyboardEventKind = {
	/** The key changed from up to down. */
	Pressed: 0,
	/** The key changed from down to up, including releases when focus leaves the keyboard target or window. */
	Released: 1
} as const;

/** The kind of transition carried by a keyboard event. */
export type KeyboardEventKind = (typeof KeyboardEventKind)[keyof typeof KeyboardEventKind];

/**
 * Physical key transitions captured since the previous keyboard publication.
 *
 * @remarks Use `read(KeyboardInputEvent)` after `publishKeyboard` to read rows in
 * capture order. A quick tap produces both a press and a release, and a held key
 * generates only one press even when the browser sends repeated keydown events.
 * Compare `sequence` across the keyboard and mouse streams for cross-device order.
 */
export const KeyboardInputEvent = event({
	/** Transition from `KeyboardEventKind`. */
	kind: u8,
	/** Physical key identifier from `KeyboardKey`. */
	key: u16,
	/** Timestamp of the browser event in milliseconds. */
	timestamp: f64,
	/** Capture order within this world. */
	sequence: f64
}, { pageCapacity: 64 });
