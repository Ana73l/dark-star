import { plugin } from '@dark-star/ecs';

import { InputEventSequence } from '../input-event-sequence.resource';

import { KeyboardInputEvent } from './keyboard-input.event';
import { Keyboard } from './keyboard.resource';
import { publishKeyboard } from './publish-keyboard.system';

/**
 * Installs physical keyboard input for a browser world.
 *
 * @remarks
 * Registers the {@link Keyboard} snapshot, {@link KeyboardInputEvent} stream,
 * and {@link publishKeyboard} system.
 * The resource listens for keydown, keyup, and blur on the browser window.
 * Order gameplay readers after the publisher to observe the current tick's input.
 */
export const BrowserKeyboard = plugin((builder) => {
	builder
		.registerResource(InputEventSequence)
		.registerResource(Keyboard)
		.registerEvent(KeyboardInputEvent)
		.registerSystem(publishKeyboard);
}).meta({
	name: '@dark-star/input/BrowserKeyboard',
	displayName: 'Browser Keyboard',
	description: 'Captures physical keyboard keys and publishes their held, pressed, and released state.'
});
