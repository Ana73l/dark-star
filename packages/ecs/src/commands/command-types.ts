import type { Component, ComponentId } from '@dark-star/entities';

/**
 * @internal
 *
 * Worker packets store payload offsets as signed 32-bit byte addresses.
 */
export const MAX_COMMAND_BYTES = 0x7fff_ffff;

/**
 * @internal
 *
 * Numeric operation codes used in command streams and worker packets.
 */
export const CommandType = {
	Spawn: 0,
	Destroy: 1,
	Attach: 2,
	Detach: 3,
	SpawnBatch: 4
} as const;
/**
 * @internal
 *
 * Numeric operation codes used in command streams and worker packets.
 */
export type CommandType = (typeof CommandType)[keyof typeof CommandType];

/**
 * @internal
 *
 * Portion of a component registry needed to encode, decode, and apply command payloads.
 */
export type ComponentResolver = {
	/**
	 * Resolves a descriptor to the ID used in the command stream.
	 *
	 * @param component - Component descriptor or the registered ID where supported.
	 * @returns The world-local component ID.
	 */
	resolveComponentId(component: Component | ComponentId): ComponentId;
	/**
	 * Looks up the descriptor for an encoded component ID.
	 *
	 * @param componentId - World-local ID of the component.
	 * @returns The component descriptor, or null if the ID is unknown.
	 */
	getComponentById(componentId: ComponentId): Component | null;
};
