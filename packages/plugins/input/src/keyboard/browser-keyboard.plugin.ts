import { plugin, write, type Plugin } from '@dark-star/ecs';

import { resolveBrowserInputTarget, type BrowserInputOptions } from '../browser-input-options';
import { InputEventSequence } from '../input-event-sequence.resource';

import { KeyboardInputEvent } from './keyboard-input.event';
import { Keyboard } from './keyboard.resource';
import { publishKeyboard } from './publish-keyboard.system';

const browserKeyboard = (target?: BrowserInputOptions['target']): Plugin => plugin((builder) => {
	builder
		.registerResource(InputEventSequence)
		.registerResource(Keyboard)
		.registerEvent(KeyboardInputEvent)
		.registerSystem(publishKeyboard)
		.onStartup([write(Keyboard)], (keyboard) => {
			keyboard.attach(resolveBrowserInputTarget(target));
		});
}).meta({
	name: '@dark-star/input/BrowserKeyboard',
	displayName: 'Browser Keyboard',
	description: 'Captures physical keyboard keys and publishes their held, pressed, and released state.'
});

const defaultBrowserKeyboard = browserKeyboard();

/**
 * Creates a plugin for physical keyboard input.
 *
 * @remarks
 * Registers the {@link Keyboard} snapshot, {@link KeyboardInputEvent} stream,
 * and {@link publishKeyboard} system.
 * The main world listens for key events on the configured target and releases
 * held keys when focus leaves that target or the browser window.
 * Order gameplay readers after the publisher to observe the current tick's input.
 *
 * @param options - Input surface to use in the main world. Defaults to the browser window.
 * @returns The plugin descriptor to pass to `addPlugin()`.
 */
export const BrowserKeyboard = (options?: BrowserInputOptions): Plugin => {
	const target = options?.target;
	return target === undefined ? defaultBrowserKeyboard : browserKeyboard(target);
};
