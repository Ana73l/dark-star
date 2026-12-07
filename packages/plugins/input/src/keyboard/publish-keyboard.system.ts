import { system, write } from '@dark-star/ecs';

import { KeyboardInputEvent } from './keyboard-input.event';
import { Keyboard } from './keyboard.resource';

/**
 * Publishes the current keyboard snapshot and captured key transitions.
 *
 * @remarks
 * Runs on the main thread, where the window listeners collect input.
 * Reads of `Keyboard` and `KeyboardInputEvent` can run after this publisher
 * to observe input for the current tick. The snapshot carries held keys forward,
 * while the event stream is replaced every tick.
 */
export const publishKeyboard = system(
	[write(Keyboard), write(KeyboardInputEvent)],
	(keyboard, events) => {
		keyboard.publish();
		keyboard.publishEvents(events);
	}
)
	.forceOnMainThread()
	.meta({
		name: '@dark-star/input/publishKeyboard',
		displayName: 'Publish Keyboard Input',
		description: 'Publishes the keyboard snapshot and key transitions for the current tick.'
	});
