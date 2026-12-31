import { system, write } from '@dark-star/ecs';

import { TouchInputEvent } from './touch-input.event';
import { Touch } from './touch.resource';

/**
 * Publishes active contacts for the current tick.
 *
 * @remarks
 * Runs in `InputPhase` on the main thread. The snapshot contains only contacts
 * still active at publication. The stream also retains completed taps and
 * cancellations in capture order.
 */
export const publishTouch = system(
	[write(Touch), write(TouchInputEvent)],
	(touch, events) => {
		touch.publish();
		touch.publishEvents(events);
	}
)
	.forceOnMainThread()
	.meta({
		name: '@dark-star/input/publishTouch',
		displayName: 'Publish Touch Input',
		description: 'Publishes the touch snapshot and touch transitions for the current tick.'
	});
