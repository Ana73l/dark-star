import { plugin } from '@dark-star/ecs';

import { Mouse } from './mouse.resource';
import { publishMouse } from './publish-mouse.system';

/**
 * Installs mouse input for a browser world.
 *
 * @remarks
 * Registers the {@link Mouse} resource and the {@link publishMouse} system. The resource
 * collects pointer movement, wheel deltas, and button transitions from window events.
 * Install the plugin before gameplay systems that use `read(Mouse)` so they see
 * the current tick's snapshot.
 */
export const BrowserMouse = plugin((builder) => {
	builder
		.registerResource(Mouse)
		.registerSystem(publishMouse);
}).meta({
	name: '@dark-star/input/BrowserMouse',
	displayName: 'Browser Mouse',
	description: 'Captures mouse buttons, position, movement, and scroll for each simulation tick.'
});
