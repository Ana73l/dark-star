import { plugin } from '@dark-star/ecs';

import { InputEventSequence } from '../input-event-sequence.resource';

import { MouseInputEvent } from './mouse-input.event';
import { Mouse } from './mouse.resource';
import { publishMouse } from './publish-mouse.system';

/**
 * Installs mouse input for a browser world.
 *
 * @remarks
 * Registers the {@link Mouse} snapshot, {@link MouseInputEvent} stream, and
 * {@link publishMouse} system. Order gameplay readers after the publisher to
 * observe pointer samples and button transitions for the current tick.
 */
export const BrowserMouse = plugin((builder) => {
	builder
		.registerResource(InputEventSequence)
		.registerResource(Mouse)
		.registerEvent(MouseInputEvent)
		.registerSystem(publishMouse);
}).meta({
	name: '@dark-star/input/BrowserMouse',
	displayName: 'Browser Mouse',
	description: 'Captures mouse buttons, position, movement, and scroll for each simulation tick.'
});
