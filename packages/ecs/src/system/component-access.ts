import { getIndex, isPairComponent, SingletonComponent } from '@dark-star/entities';
import type { Component, PairTarget } from '@dark-star/entities';

import { AccessType, isAccess } from '../access';
import { EntityLookup } from '../entity-lookup';
import { QuerySelector } from '../query/query-selector';

/**
 * @internal
 *
 * Declares the components a parameter can read or write for conflict checks.
 */
type ComponentAccess = {
	/**
	 * Components or parameters that the system may read.
	 */
	readonly reads: ReadonlySet<Component>;
	/**
	 * Components or parameters that the system may mutate.
	 */
	readonly writes: ReadonlySet<Component>;
};

/**
 * @internal
 *
 * Checks whether a parameter declares component read and write sets.
 *
 * @param target - Target descriptor, view, or storage receiving the operation.
 * @returns True for a component access declaration.
 */
export const isComponentAccess = (target: unknown): target is QuerySelector | EntityLookup =>
	target instanceof QuerySelector || target instanceof EntityLookup;

/**
 * @internal
 *
 * Tests whether pair endpoint patterns can address the same relationship target.
 *
 * @param left - First pair target or wildcard.
 * @param right - Second pair target or wildcard.
 * @returns True when both patterns can select the same target.
 */
const pairTargetsOverlap = (left: PairTarget, right: PairTarget): boolean => {
	if (left === right) {
		return true;
	}

	// A component descriptor and a numeric id can name the same target in a world.
	if (typeof left === 'bigint') {
		return typeof right !== 'bigint' || getIndex(left) === getIndex(right);
	}

	return typeof right === 'bigint';
};

/**
 * @internal
 *
 * Tests whether a component access set covers a descriptor or matching relationship pair.
 *
 * @param components - Set of declared component accesses.
 * @param component - Component descriptor or the registered ID where supported.
 * @returns True when the descriptor or an overlapping pair is covered.
 */
const hasComponent = (components: ReadonlySet<Component>, component: Component): boolean => {
	if (components.has(component)) {
		return true;
	}
	if (!isPairComponent(component)) {
		return false;
	}

	for (const other of components) {
		if (isPairComponent(other) && other.relation === component.relation &&
			pairTargetsOverlap(component.target, other.target)) {
			return true;
		}
	}

	return false;
};

/**
 * @internal
 *
 * Compares component access sets, including relationship pair patterns.
 *
 * @param access - Read and write sets declared by the first parameter.
 * @param other - Other parameter or access declaration.
 * @returns True when either declaration writes data the other can access.
 */
export const componentAccessConflicts = (access: ComponentAccess, other: unknown): boolean => {
	const accessor = isAccess(other);
	const target = accessor ? other.target : other;

	if (accessor && target instanceof SingletonComponent) {
		return access.writes.has(target) || (other.access === AccessType.Write && access.reads.has(target));
	}
	if (!isComponentAccess(target)) {
		return false;
	}

	for (const component of access.writes) {
		if (hasComponent(target.writes, component) || hasComponent(target.reads, component)) {
			return true;
		}
	}
	for (const component of access.reads) {
		if (hasComponent(target.writes, component)) {
			return true;
		}
	}

	return false;
};
