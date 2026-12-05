import { plugin } from '@dark-star/ecs';

import { Keyboard } from './keyboard.resource';
import { publishKeyboard } from './publish-keyboard.system';

/**
 * Installs physical keyboard input for a browser world.
 *
 * @remarks
 * Registers the {@link Keyboard} resource and the {@link publishKeyboard} system.
 * The resource listens for keydown, keyup, and blur on the browser window.
 * Install the plugin before gameplay systems that use `read(Keyboard)` so
 * they see the current tick's snapshot.
 */
export const BrowserKeyboard = plugin((builder) => {
	builder
		.registerResource(Keyboard)
		.registerSystem(publishKeyboard);
}).meta({
	name: '@dark-star/input/BrowserKeyboard',
	displayName: 'Browser Keyboard',
	description: 'Captures physical keyboard keys and publishes their held, pressed, and released state.'
});
