import { assert } from '@dark-star/misc';
import type { Component, SpawnDefinition, SpawnNode } from '@dark-star/entities';

import { COMPONENT_BYTES, decodeComponent, encodeComponent } from './component-packet';
import type { ComponentResolver } from './command-types';

const WORD = Uint32Array.BYTES_PER_ELEMENT;
const HEADER_BYTES = 2 * WORD;
const NODE_BYTES = 2 * WORD;

/**
 * @internal
 *
 * Measures the shared definition once per batch. A tree with N nodes has N - 1
 * target indices plus one root index. Flat spawns omit this section entirely.
 */
export const definitionBytes = (shape: SpawnDefinition): number =>
	HEADER_BYTES + shape.components.length * COMPONENT_BYTES + (shape.nodes?.length ?? 0) * (NODE_BYTES + WORD);

/**
 * @internal
 *
 * Writes the payload size, optional topology and world-local component IDs. Each
 * target is a backward index into the current root instance. No prefab registration
 * or worker-side allocation of live entity IDs is required.
 *
 * @returns Byte offset where the packed component data begins.
 */
export const encodeDefinition = (
	view: DataView, offset: number, shape: SpawnDefinition, length: number, resolver: ComponentResolver
): number => {
	const { components, nodes } = shape;
	view.setUint32(offset, length, true);
	view.setUint32(offset + WORD, nodes?.length ?? 0, true);
	offset += HEADER_BYTES;

	if (nodes) {
		view.setUint32(offset, shape.root!, true);
		offset += WORD;
		for (const { end, targets } of nodes) {
			view.setUint32(offset, end, true);
			view.setUint32(offset + WORD, targets.length, true);
			offset += NODE_BYTES;
			for (const target of targets) {
				view.setUint32(offset, target, true);
				offset += WORD;
			}
		}
	}

	for (const component of components) {
		encodeComponent(view, offset, component, resolver);
		offset += COMPONENT_BYTES;
	}

	return offset;
};

/**
 * @internal
 *
 * Reconstructs column ownership and validates all ranges before accepting a
 * worker batch. Initializers and defaults have already been applied to its columns.
 */
export const decodeDefinition = (
	view: DataView, offset: number, componentCount: number, resolver: ComponentResolver
): { shape: SpawnDefinition; dataStart: number; length: number } => {
	assert(offset + HEADER_BYTES <= view.byteLength, 'Worker spawn header is truncated');
	const length = view.getUint32(offset, true);
	const count = view.getUint32(offset + WORD, true);
	offset += HEADER_BYTES;
	const dataStart = offset + count * (NODE_BYTES + WORD) + componentCount * COMPONENT_BYTES;
	assert(dataStart + length <= view.byteLength, 'Worker spawn data is truncated');

	let root: number | undefined;
	let nodes: SpawnNode[] | undefined;
	if (count) {
		root = view.getUint32(offset, true);
		offset += WORD;
		assert(root < count && count <= componentCount + 1, 'Invalid worker prefab root');
		nodes = [];
		let start = 0;
		let remaining = count - 1;
		for (let i = 0; i < count; i++) {
			const end = view.getUint32(offset, true);
			const links = view.getUint32(offset + WORD, true);
			offset += NODE_BYTES;
			assert(end <= componentCount && end >= start + links && links <= remaining, 'Invalid worker prefab columns');
			const targets: number[] = [];
			for (let j = 0; j < links; j++) {
				const target = view.getUint32(offset, true);
				assert(target < i, 'Invalid worker prefab target');
				targets.push(target);
				offset += WORD;
			}
			nodes.push({ start, end, targets });
			remaining -= links;
			start = end;
		}
		assert(remaining === 0 && start === componentCount, 'Incomplete worker prefab definition');
	}

	const components: Component[] = [];
	for (let i = 0; i < componentCount; i++) {
		components.push(decodeComponent(view, offset, resolver));
		offset += COMPONENT_BYTES;
	}

	if (nodes) {
		for (const { start, end, targets } of nodes) {
			for (let slot = start; slot < end; slot++) {
				assert((typeof components[slot] === 'function') === (slot >= end - targets.length),
					'Invalid worker prefab relationship');
			}
		}
	}

	return { shape: { components, root, nodes }, dataStart, length };
};
