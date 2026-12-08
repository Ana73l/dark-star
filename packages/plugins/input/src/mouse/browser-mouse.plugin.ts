import { plugin, write, type Plugin } from '@dark-star/ecs';

import { resolveBrowserInputTarget, type BrowserInputOptions } from '../browser-input-options';
import { InputEventSequence } from '../input-event-sequence.resource';

import { MouseInputEvent } from './mouse-input.event';
import { Mouse } from './mouse.resource';
import { publishMouse } from './publish-mouse.system';

const browserMouse = (target?: BrowserInputOptions['target']): Plugin => plugin((builder) => {
	builder
		.registerResource(InputEventSequence)
		.registerResource(Mouse)
		.registerEvent(MouseInputEvent)
		.registerSystem(publishMouse)
		.onStartup([write(Mouse)], (mouse) => {
			mouse.attach(resolveBrowserInputTarget(target));
		});
}).meta({
	name: '@dark-star/input/BrowserMouse',
	displayName: 'Browser Mouse',
	description: 'Captures mouse buttons, position, movement, and scroll for each simulation tick.'
});

const defaultBrowserMouse = browserMouse();

/**
 * Creates a plugin for browser mouse input.
 *
 * @remarks
 * Registers the {@link Mouse} snapshot, {@link MouseInputEvent} stream, and
 * {@link publishMouse} system. An element target captures mouse drags and
 * prevents native wheel scrolling. Order gameplay readers after the publisher
 * to observe pointer samples and button transitions for the current tick.
 *
 * @param options - Input surface to use in the main world. Defaults to the browser window.
 * @returns The plugin descriptor to pass to `addPlugin()`.
 */
export const BrowserMouse = (options?: BrowserInputOptions): Plugin => {
	const target = options?.target;
	return target === undefined ? defaultBrowserMouse : browserMouse(target);
};
