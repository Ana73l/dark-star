import { event, f64, i32, u8 } from '@dark-star/ecs';

/** Transitions of one finger on the input surface. */
export const TouchEventKind = {
	/** A new finger made contact. Its ID identifies this contact until it ends. */
	Pressed: 0,
	/** The finger lifted normally at the reported position. */
	Released: 1,
	/** An active contact changed position or another pointer property. */
	Moved: 2,
	/** The browser interrupted the contact, capture was lost or the window lost focus. */
	Canceled: 3
} as const;

/** The kind of transition stored in a touch event row. */
export type TouchEventKind = (typeof TouchEventKind)[keyof typeof TouchEventKind];

/**
 * Individual touch transitions captured since the last publication.
 *
 * @remarks
 * Read this stream to track a gesture from press to release, even if it
 * starts and ends between ticks. A canceled contact has no subsequent
 * release. Compare `sequence` across device streams to recover capture order.
 */
export const TouchInputEvent = event({
	/** Transition from `TouchEventKind`. */
	kind: u8,
	/** Browser pointer ID. The browser may reuse it after release or cancellation. */
	id: i32,
	/** Horizontal position in viewport CSS pixels. */
	x: f64,
	/** Vertical position in viewport CSS pixels. */
	y: f64,
	/** Modifier keys at capture time, or zero for cancellations. */
	modifiers: u8,
	/** Browser event timestamp in milliseconds. */
	timestamp: f64,
	/** Capture order within this world. */
	sequence: f64
}, { pageCapacity: 64 });
