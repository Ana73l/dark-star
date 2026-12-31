import { Startup, plugin, type Plugin } from '@dark-star/ecs';

import type { BrowserInputOptions } from '../browser-input-options';
import { InputEventSequence } from '../input-event-sequence.resource';
import { InputPhase } from '../input.phase';

import { attachMouse } from './attach-mouse.system';
import { MouseInputEvent } from './mouse-input.event';
import { Mouse } from './mouse.resource';
import { publishMouse } from './publish-mouse.system';

const browserMouse = (target?: BrowserInputOptions['target']): Plugin => plugin((builder) => {
	builder
		.registerResource(InputEventSequence)
		.registerResource(Mouse)
		.registerEvent(MouseInputEvent)
		.registerSystem(attachMouse(target), Startup)
		.registerSystem(publishMouse, InputPhase);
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
 * Registers the {@link Mouse} snapshot and {@link MouseInputEvent} stream.
 * The system created by {@link attachMouse} connects the device during
 * {@link Startup}, and {@link publishMouse} runs in {@link InputPhase}.
 * An element target captures mouse drags and prevents native wheel scrolling.
 * Mouse Pointer Events keep compatibility clicks from touches and pens out
 * of the mouse stream. Install the corresponding device plugins to read them.
 *
 * @param options - Input surface to use in the main world. Defaults to the browser window.
 * @returns The plugin descriptor to pass to `addPlugin()`.
 */
export const BrowserMouse = (options?: BrowserInputOptions): Plugin => {
	const target = options?.target;
	return target === undefined ? defaultBrowserMouse : browserMouse(target);
};
