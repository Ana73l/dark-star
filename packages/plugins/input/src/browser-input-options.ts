import { assert } from '@dark-star/ecs';

/** Configures where a browser input plugin collects DOM events. */
export interface BrowserInputOptions {
	/**
	 * Element or CSS selector for the input surface. Omit it to listen on `window`.
	 *
	 * @remarks
	 * Selectors are resolved against the main world's document during startup.
	 * A keyboard target needs focus on itself or one of its descendants to
	 * receive key events. An element captures pointer interactions that start
	 * on it. The mouse plugin prevents native wheel scrolling on that element.
	 * Set `touch-action` in CSS to choose which browser gestures remain available.
	 */
	readonly target?: HTMLElement | string;
}

/**
 * @internal
 *
 * Resolves a configured element at startup. An undefined target uses the window.
 */
export const resolveBrowserInputTarget = (target: BrowserInputOptions['target']): HTMLElement | undefined => {
	if (typeof window === 'undefined') {
		return undefined;
	}
	if (typeof target !== 'string') {
		return target;
	}

	const element = document.querySelector(target);

	assert(element, `Browser input target not found: ${target}`);
	assert(
		element instanceof HTMLElement,
		`Browser input target must be an HTML element: ${target}`
	);

	return element;
};
