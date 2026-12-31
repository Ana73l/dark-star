/**
 * Controls on the primary pen, independent of the browser's button numbering.
 *
 * @remarks
 * Pass a member to `pen.held()`, `pen.pressed()` or `pen.released()`.
 * Devices vary in which controls they report. A pen can hover with its
 * barrel button held while the tip remains above the surface.
 */
export const PenButton = {
	/** Writing tip in contact with the surface. */
	Tip: 0,
	/** Side button on the barrel of the pen. */
	Barrel: 1,
	/** Eraser end or a hardware control that activates the eraser. */
	Eraser: 2
} as const;

/** Identifier of a control available in a pen snapshot or button transition. */
export type PenButton = (typeof PenButton)[keyof typeof PenButton];

/** DOM `buttons` bits for tip, barrel and eraser, indexed by PenButton. */
export const penButtonMasks = [1, 2, 32] as const;
