/** Modifier flags captured with mouse, touch and pen events. */
export const InputModifier = {
	/** Shift was held. */
	Shift: 1,
	/** Control was held. */
	Control: 2,
	/** Alt was held. */
	Alt: 4,
	/** Meta was held, such as Command on macOS. */
	Meta: 8
} as const;

/** A single modifier flag. */
export type InputModifier = (typeof InputModifier)[keyof typeof InputModifier];

/**
 * Checks whether a modifier key was held when a pointer or wheel event was captured.
 *
 * @param modifiers - The event’s `modifiers` value.
 * @param modifier - The key to check.
 */
export const hasModifier = (modifiers: number, modifier: InputModifier): boolean =>
	(modifiers & modifier) !== 0;

/**
 * @internal
 *
 * Samples the browser's modifier flags at capture time. The keyboard snapshot
 * can already reflect later key transitions by the time a system reads the event.
 */
export const readModifiers = (event: MouseEvent): number =>
	(event.shiftKey ? InputModifier.Shift : 0)
	| (event.ctrlKey ? InputModifier.Control : 0)
	| (event.altKey ? InputModifier.Alt : 0)
	| (event.metaKey ? InputModifier.Meta : 0);
