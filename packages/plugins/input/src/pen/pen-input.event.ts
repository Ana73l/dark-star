import { event, f32, f64, i8, u8 } from '@dark-star/ecs';

/** Transitions and samples of the primary pen on the input surface. */
export const PenEventKind = {
	/** A pen control went down, including the tip touching the surface. */
	Pressed: 0,
	/** A pen control went up or the tip lifted. */
	Released: 1,
	/** A new sample arrived, including pressure or tilt changes at a fixed position. */
	Moved: 2,
	/** The pen left the input surface or went out of range. */
	LeftTarget: 3,
	/** The browser interrupted the interaction, capture was lost or the window lost focus. */
	Canceled: 4
} as const;

/** The kind of sample or transition stored in a pen event row. */
export type PenEventKind = (typeof PenEventKind)[keyof typeof PenEventKind];

/**
 * Primary pen samples and button transitions captured since the last publication.
 *
 * @remarks
 * Each sample includes its own pressure and tilt so a stroke can vary in
 * thickness within a tick. Use `sequence` to order samples relative to the
 * other input streams and `timestamp` to measure the interval between samples.
 *
 * A button change during movement produces the button transitions followed
 * by one `Moved` record at the same timestamp. After `Canceled`, movement
 * can update the pen position, but only a new press can begin a stroke.
 */
export const PenInputEvent = event({
	/** Transition or sample from `PenEventKind`. */
	kind: u8,
	/** `PenButton` identifier for pressed and released records only. */
	button: u8,
	/** Horizontal position in viewport CSS pixels. */
	x: f64,
	/** Vertical position in viewport CSS pixels. */
	y: f64,
	/** Normalized pressure from zero to one. Cancellation clears pressure. */
	pressure: f32,
	/** Tilt toward the right in degrees from -90 to 90, or zero if unavailable. */
	tiltX: i8,
	/** Tilt toward the bottom in degrees from -90 to 90, or zero if unavailable. */
	tiltY: i8,
	/** Modifier keys at capture time, or zero for cancellations. */
	modifiers: u8,
	/** Browser event timestamp in milliseconds. */
	timestamp: f64,
	/** Capture order within this world. */
	sequence: f64
}, { pageCapacity: 64 });
