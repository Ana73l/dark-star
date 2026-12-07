import { resource } from '@dark-star/ecs';

/**
 * Assigns a sequence number to each keyboard or mouse event captured in this world.
 *
 * @remarks Both browser listeners use the same counter on the main world. Sequence
 * numbers increase in capture order, so consumers can merge the two device streams.
 * The worker-capable device resources resolve this dependency in each worker world
 * as well. The browser listeners advance only the main world's counter.
 */
export const InputEventSequence = resource(() => {
	let sequence = 0;
	return () => sequence++;
}, { mainThreadOnly: false });
