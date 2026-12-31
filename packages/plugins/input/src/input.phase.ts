import { PreTick, phase } from '@dark-star/ecs';

/**
 * Publishes keyboard, mouse, touch and pen input during {@link PreTick}.
 *
 * @remarks
 * A system in the default `Tick` phase that reads a snapshot or event stream
 * sees the current tick's input regardless of plugin registration order.
 * To map input to gameplay actions during preparation, register the mapping
 * systems in a sibling phase created with `phase(PreTick).after(InputPhase)`.
 */
export const InputPhase = phase(PreTick)
	.meta({
		name: '@dark-star/input/InputPhase',
		displayName: 'Input',
		description: 'Publishes device snapshots and event streams for the current tick.'
	});
