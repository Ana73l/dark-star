import { system, write } from '@dark-star/ecs';

import { PenInputEvent } from './pen-input.event';
import { Pen } from './pen.resource';

/**
 * Publishes the primary pen's position, pressure, tilt and buttons for the current tick.
 *
 * @remarks
 * Runs in `InputPhase` on the main thread. The snapshot retains the latest sample
 * while the stream preserves pressure, tilt and button transitions between
 * publications. Both are readable on ECS workers.
 */
export const publishPen = system(
	[write(Pen), write(PenInputEvent)],
	(pen, events) => {
		pen.publish();
		pen.publishEvents(events);
	}
)
	.forceOnMainThread()
	.meta({
		name: '@dark-star/input/publishPen',
		displayName: 'Publish Pen Input',
		description: 'Publishes the pen snapshot, stroke samples and button transitions for the current tick.'
	});
