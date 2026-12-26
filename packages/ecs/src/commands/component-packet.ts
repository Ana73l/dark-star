import { assert } from '@dark-star/misc';
import { isPairComponent } from '@dark-star/entities';
import type { Component, RelationshipComponent } from '@dark-star/entities';

import type { ComponentResolver } from './command-types';

/**
 * @internal
 *
 * Each descriptor occupies two 64-bit slots. A pair needs the full target
 * ID because a packed pair ID alone omits the target's generation.
 */
export const COMPONENT_BYTES = 2 * BigUint64Array.BYTES_PER_ELEMENT;

/**
 * @internal
 *
 * Writes a component or relationship followed by its optional target.
 * Zero marks an ordinary component. A negative target identifies a registered
 * component so the receiving registry can recover its schema for pair data.
 *
 * @param view - Worker packet containing the descriptor.
 * @param offset - First byte of the descriptor.
 * @param component - Descriptor in a spawn shape or a deferred edit.
 * @param resolver - Worker registry providing world-local component IDs.
 */
export const encodeComponent = (
	view: DataView, offset: number, component: Component, resolver: ComponentResolver
): void => {
	let id: bigint;
	let target = 0n;
	if (isPairComponent(component)) {
		id = resolver.resolveComponentId(component.relation);
		if (typeof component.target === 'bigint') {
			assert(component.target > 0n, 'Invalid worker pair target');
			target = component.target;
		} else {
			target = -resolver.resolveComponentId(component.target);
		}
	} else {
		id = resolver.resolveComponentId(component);
	}

	view.setBigUint64(offset, id, true);
	view.setBigInt64(offset + BigUint64Array.BYTES_PER_ELEMENT, target, true);
};

/**
 * @internal
 *
 * Reconstructs a descriptor for resolution by the main registry. Entity targets
 * retain their generation so a stale command cannot link to a recycled slot.
 *
 * @param view - Received worker packet.
 * @param offset - First byte of a complete descriptor.
 * @param resolver - Main registry for the receiving world.
 * @returns The registered component or a pair with its original target.
 */
export const decodeComponent = (view: DataView, offset: number, resolver: ComponentResolver): Component => {
	const component = resolver.getComponentById(view.getBigUint64(offset, true));
	assert(component, 'Command component id is not registered');

	const targetId = view.getBigInt64(offset + BigUint64Array.BYTES_PER_ELEMENT, true);
	if (targetId === 0n) {
		return component;
	}

	const target = targetId < 0n ? resolver.getComponentById(-targetId) : targetId;
	assert(typeof component === 'function' && target, 'Invalid worker pair');

	return (component as RelationshipComponent)(target);
};
