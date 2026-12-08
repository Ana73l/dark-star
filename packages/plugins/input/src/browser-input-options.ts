/** Configures where a browser input plugin collects DOM events. */
export interface BrowserInputOptions {
	/**
	 * Element or CSS selector for the input surface. Omit it to listen on `window`.
	 *
	 * @remarks
	 * Selectors are resolved against the main world's document during startup.
	 * A keyboard target needs focus on itself or one of its descendants to
	 * receive key events. A mouse target captures drags and cancels native
	 * wheel scrolling on the surface.
	 */
	readonly target?: HTMLElement | string;
}

/**
 * Resolves a configured element at startup. An undefined target uses the window.
 *
 * @internal
 */
export const resolveBrowserInputTarget = (target: BrowserInputOptions['target']): HTMLElement | undefined => {
	if (typeof window === 'undefined') {
		return undefined;
	}
	if (typeof target !== 'string') {
		return target;
	}

	const element = document.querySelector(target);
	if (!element) {
		throw new Error(`Browser input target not found: ${target}`);
	}
	if (!(element instanceof HTMLElement)) {
		throw new Error(`Browser input target must be an HTML element: ${target}`);
	}
	return element;
};
