/** Modifier flags captured with a browser mouse event. */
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
 * Checks whether a modifier key was held when a mouse event was captured.
 *
 * @param modifiers - The event’s `modifiers` value.
 * @param modifier - The key to check.
 */
export function hasModifier(modifiers: number, modifier: InputModifier): boolean {
	return (modifiers & modifier) !== 0;
}
