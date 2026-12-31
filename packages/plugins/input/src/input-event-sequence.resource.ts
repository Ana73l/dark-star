import { resource } from '@dark-star/ecs';

/**
 * Assigns a sequence number to each input event captured in this world.
 *
 * @remarks All browser listeners use the same counter on the main world. Sequence
 * numbers increase in capture order, so consumers can merge device streams.
 * The worker-capable device resources resolve this dependency in each worker world
 * as well. The browser listeners advance only the main world's counter.
 */
export const InputEventSequence = resource(() => {
	let sequence = 0;
	return () => sequence++;
}, { mainThreadOnly: false });
