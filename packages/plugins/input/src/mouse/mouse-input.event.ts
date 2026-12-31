import { event, f64, u8 } from '@dark-star/ecs';

/** Mouse samples, button transitions, and pointer lifecycle events recorded by the browser mouse plugin. */
export const MouseEventKind = {
	/** A button changed from up to down. */
	Pressed: 0,
	/** A tracked button went up, even if another button remains down. */
	Released: 1,
	/** The browser reported pointer movement. */
	Moved: 2,
	/** The browser reported horizontal or vertical scrolling. */
	Scrolled: 3,
	/**
	 * The browser reported that the mouse pointer left the configured element and its descendants.
	 *
	 * @remarks The event carries the leave position and modifiers, with zero movement deltas.
	 * Pointer capture can defer this event until capture ends.
	 */
	LeftTarget: 4,
	/**
	 * Mouse input was interrupted by pointer cancellation, early capture loss, or window blur.
	 *
	 * @remarks One record represents the interruption for the device. Previously
	 * held buttons each report a release edge in the mouse snapshot.
	 */
	Canceled: 5
} as const;

/** The kind of sample or transition carried by a mouse event. */
export type MouseEventKind = (typeof MouseEventKind)[keyof typeof MouseEventKind];

/**
 * Mouse samples, button transitions, and pointer lifecycle events captured since the previous publication.
 *
 * @remarks Use `read(MouseInputEvent)` after `publishMouse` to read rows in
 * capture order. When a button changes while the mouse moves, its transition
 * precedes the movement row. The movement deltas retain the browser's values
 * even when only the viewport coordinates changed. Compare `sequence` across
 * device streams for cross-device order.
 */
export const MouseInputEvent = event({
	/** Sample or transition from `MouseEventKind`. */
	kind: u8,
	/** `MouseButton` identifier for press and release events. */
	button: u8,
	/** Modifier keys held at capture time. Cancellation records have a value of zero. */
	modifiers: u8,
	/** Horizontal position in viewport CSS pixels. */
	x: f64,
	/** Vertical position in viewport CSS pixels. */
	y: f64,
	/** Reported horizontal movement or horizontal scroll normalized to pixels. */
	deltaX: f64,
	/** Reported vertical movement or vertical scroll normalized to pixels. */
	deltaY: f64,
	/** Timestamp of the browser event in milliseconds. */
	timestamp: f64,
	/** Capture order within this world. */
	sequence: f64
}, { pageCapacity: 128 });
