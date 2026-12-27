import { system, write } from '@dark-star/ecs';

import { resolveBrowserInputTarget, type BrowserInputOptions } from '../browser-input-options';

import { Keyboard } from './keyboard.resource';

/**
 * Creates a startup system that connects the world's keyboard resource to a browser surface.
 *
 * @remarks
 * `BrowserKeyboard()` registers this system in `Startup`. Each main world resolves the
 * selector after its resources initialize and removes the listeners on disposal.
 * The target must have focus or contain the focused element to receive key events.
 *
 * @param target - HTML element or CSS selector. Defaults to the browser window.
 * @returns A system that attaches the listeners once when registered in `Startup`.
 */
export const attachKeyboard = (target?: BrowserInputOptions['target']) => system([write(Keyboard)], (keyboard) => {
	keyboard.attach(resolveBrowserInputTarget(target));
})
	.forceOnMainThread()
	.meta({
		name: '@dark-star/input/attachKeyboard',
		displayName: 'Attach Keyboard Input',
		description: 'Connects browser keyboard listeners to the configured input surface during startup.'
	});
