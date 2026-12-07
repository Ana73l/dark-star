import { system, write } from '@dark-star/ecs';

import { MouseInputEvent } from './mouse-input.event';
import { Mouse } from './mouse.resource';

/**
 * Publishes the current mouse snapshot and captured samples and transitions.
 *
 * @remarks
 * Runs on the main thread, where the window listeners collect input.
 * Reads of `Mouse` and `MouseInputEvent` can run after this publisher to observe
 * input for the current tick. The snapshot accumulates movement and wheel deltas,
 * while the event stream exposes each sample in capture order.
 */
export const publishMouse = system(
	[write(Mouse), write(MouseInputEvent)],
	(mouse, events) => {
		mouse.publish();
		mouse.publishEvents(events);
	}
)
	.forceOnMainThread()
	.meta({
		name: '@dark-star/input/publishMouse',
		displayName: 'Publish Mouse Input',
		description: 'Publishes the mouse snapshot and input events for the current tick.'
	});
