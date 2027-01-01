import { assert } from '@dark-star/ecs';
import type { DataFromSchema, EventDescriptor, Schema } from '@dark-star/ecs';

import { useWorld } from './world-provider';

/**
 * Creates an event sender for Solid handlers such as a buy or upgrade button.
 *
 * @remarks Each call copies the supplied fields before queuing a main-thread
 *   write through `world.execute()`. A click during a tick waits for that
 *   tick to commit. The returned promise confirms publication, while gameplay
 *   systems decide how to handle the event on a subsequent tick.
 * @typeParam T - Event schema registered in the provider's world.
 * @param descriptor - Event stream the handler writes to.
 * @returns A sender resolving to the stream's emit result. Calls after shutdown reject.
 * @throws When the world builder did not register the event.
 */
export const useEmit = <T extends Schema>(
	descriptor: EventDescriptor<T>
): ((data?: Partial<DataFromSchema<T>>) => Promise<boolean>) => {
	const world = useWorld();
	assert(world.events.get(descriptor), 'Register the event with the world before calling useEmit');
	const parameters = [descriptor] as const;

	return data => {
		const payload = data && { ...data };

		return world.execute(parameters, stream => stream.emit(payload));
	};
};
