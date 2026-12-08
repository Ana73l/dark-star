import { event, f64, u8 } from '@dark-star/ecs';

/** Mouse samples and button transitions recorded by the browser mouse plugin. */
export const MouseEventKind = {
	/** A button changed from up to down. */
	Pressed: 0,
	/** A button changed from down to up, including releases when a drag loses capture or the window loses focus. */
	Released: 1,
	/** The browser reported pointer movement. */
	Moved: 2,
	/** The browser reported horizontal or vertical scrolling. */
	Scrolled: 3
} as const;

/** The kind of sample or transition carried by a mouse event. */
export type MouseEventKind = (typeof MouseEventKind)[keyof typeof MouseEventKind];

/**
 * Mouse samples and button transitions captured since the previous mouse publication.
 *
 * @remarks Use `read(MouseInputEvent)` after `publishMouse` to read rows in
 * capture order. Each movement or scroll event produces its own row. Compare
 * `sequence` across the mouse and keyboard streams for cross-device order.
 */
export const MouseInputEvent = event({
	/** Sample or transition from `MouseEventKind`. */
	kind: u8,
	/** `MouseButton` identifier for press and release events. */
	button: u8,
	/** Modifier keys held at capture time. Releases generated on blur or capture loss have a value of zero. */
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
});
