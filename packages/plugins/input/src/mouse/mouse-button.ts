/**
 * Mouse button identifiers matching the browser's `MouseEvent.button` values.
 *
 * @remarks
 * Pass one identifier to the `Mouse` resource's `held`, `pressed`, or
 * `released` method. The values describe the button's configured role.
 */
export const MouseButton = {
	/** The primary click button, commonly the left button. */
	Primary: 0,
	/** The auxiliary click button, commonly the scroll wheel button. */
	Middle: 1,
	/** The secondary click button, commonly the right button. */
	Secondary: 2,
	/** The button commonly assigned to browser back. */
	Back: 3,
	/** The button commonly assigned to browser forward. */
	Forward: 4
} as const;

/** Union of the button identifiers accepted by the `Mouse` resource. */
export type MouseButton = (typeof MouseButton)[keyof typeof MouseButton];

/** Number of flag bytes reserved for mouse buttons in each state buffer. */
export const mouseButtonCount = Object.keys(MouseButton).length;
