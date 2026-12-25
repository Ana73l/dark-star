import { assert } from '@dark-star/ecs';

import { identity, multiply, transformedBounds, type Matrix } from './matrix';
import type { Bounds3, ModelAsset, ModelPrimitive } from './model';

type ModelTree = Pick<ModelAsset, 'roots' | 'nodes' | 'meshes'>;

/** @internal Walks the selected scene once when compiling or measuring a model. */
export const visitPrimitives = (
	model: ModelTree,
	visit: (primitive: ModelPrimitive, transform: Matrix, node: number) => void
): void => {
	const base = identity();
	const pending = model.roots.map((index) => ({ index, parent: base })).reverse();
	const seen = new Set<number>();

	while (pending.length > 0) {
		const { index, parent } = pending.pop()!;
		const node = model.nodes[index];
		assert(node && !seen.has(index), 'Invalid glTF node hierarchy');
		seen.add(index);
		const transform = identity();
		multiply(transform, parent, node.localTransform);

		if (node.mesh !== undefined) {
			const mesh = model.meshes[node.mesh];
			assert(mesh, 'Missing glTF mesh');

			for (const primitive of mesh.primitives) {
				visit(primitive, transform, index);
			}
		}

		for (let i = node.children.length - 1; i >= 0; i--) {
			pending.push({ index: node.children[i], parent: transform });
		}
	}
};

/** @internal */
export const modelBounds = (model: ModelTree): Bounds3 => {
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	visitPrimitives(model, (primitive, transform) => {
		const bounds = transformedBounds(primitive.bounds, transform);

		for (let axis = 0; axis < 3; axis++) {
			min[axis] = Math.min(min[axis], bounds.min[axis]);
			max[axis] = Math.max(max[axis], bounds.max[axis]);
		}
	});

	return min[0] === Infinity ? { min: [0, 0, 0], max: [0, 0, 0] } : { min, max };
};
