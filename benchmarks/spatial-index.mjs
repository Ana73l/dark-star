import { assert, createPair } from '../packages/ecs/dist/esm/index.js';

export const LOOSE = 0.125;

export const makeTree = (bodyCount, archetypeCount) => {
	// A distinct relationship target creates table-index entries in every worker.
	// Keep the same practical table budget and tree depth in both cases.
	const tableDepth = Math.floor(Math.log2(8192 / archetypeCount) / 3);
	const bodyDepth = Math.max(1, Math.ceil(Math.log2(bodyCount / 64) / 3));
	const depth = Math.min(tableDepth, bodyDepth);
	const levels = [];
	let offset = 0;
	for (let level = 0; level <= depth; level++) {
		const side = 2 ** level;
		const count = side ** 3;
		levels.push({ offset, side, count });
		offset += count;
	}
	const leaf = levels.at(-1);
	return { levels, side: leaf.side, firstLeaf: leaf.offset, leaves: leaf.count, nodes: offset };
};

export const cellOf = (side, x, y, z) => (x | 0) + side * ((y | 0) + side * (z | 0));

export const staysInCell = (side, leaf, x, y, z) => {
	const a = leaf % side;
	const b = ((leaf / side) | 0) % side;
	const c = (leaf / (side * side)) | 0;
	return x >= a - LOOSE && x < a + 1 + LOOSE && y >= b - LOOSE && y < b + 1 + LOOSE &&
		z >= c - LOOSE && z < c + 1 + LOOSE;
};

export const forEachNode = (tree, visit) => {
	for (let level = 0; level < tree.levels.length; level++) {
		const { side, offset } = tree.levels[level];
		const previous = tree.levels[level - 1];
		const width = tree.side / side;
		for (let z = 0; z < side; z++) {
			for (let y = 0; y < side; y++) {
				for (let x = 0; x < side; x++) {
					const node = offset + cellOf(side, x, y, z);
					const parent = previous ? previous.offset + cellOf(previous.side, x >> 1, y >> 1, z >> 1) : -1;
					visit(node, parent, x * width, y * width, z * width, width);
				}
			}
		}
	}
};

const levelOf = (tree, node) => {
	let level = tree.levels.length - 1;
	while (node < tree.levels[level].offset) {
		level--;
	}
	return level;
};

// The fixed topology has implicit child indices in the packed representation.
const pushPackedChildren = (tree, node, stack, length) => {
	const level = levelOf(tree, node);
	const { side, offset } = tree.levels[level];
	const next = tree.levels[level + 1];
	const local = node - offset;
	const first = next.offset + cellOf(next.side, (local % side) * 2, (((local / side) | 0) % side) * 2,
		((local / (side * side)) | 0) * 2);
	const plane = next.side ** 2;
	for (let d = 0; d < 2; d++) {
		for (let r = 0; r < 2; r++) {
			const left = first + d * plane + r * next.side;
			stack[length++] = left;
			stack[length++] = left + 1;
		}
	}
	return length;
};

export class PackedMembership {
	constructor(tree, bodyCount, BufferType, owner) {
		this.tree = tree;
		this.Buffer = BufferType;
		this.headers = undefined;
		this.slots = undefined;
		this.pending = undefined;
		this.free = [];
		if (owner) {
			const initial = 2 ** Math.ceil(Math.log2(Math.max(4, bodyCount / tree.leaves * 1.5)));
			this.headers = new Uint32Array(new BufferType(tree.leaves * 3 * Uint32Array.BYTES_PER_ELEMENT));
			this.slots = new Uint32Array(new BufferType(tree.leaves * initial * Uint32Array.BYTES_PER_ELEMENT));
			this.rows = new Uint32Array(bodyCount);
			this.used = this.slots.length;
			for (let leaf = 0; leaf < tree.leaves; leaf++) {
				this.headers[leaf * 3] = leaf * initial;
				this.headers[leaf * 3 + 2] = initial;
			}
			this.pending = [this.headers.buffer, this.slots.buffer];
		}
	}

	drainChanges() {
		const pending = this.pending;
		this.pending = undefined;
		return pending;
	}

	applyChanges([headers, slots]) {
		this.headers = new Uint32Array(headers);
		this.slots = new Uint32Array(slots);
	}

	add(leaf, slot) {
		const index = leaf * 3;
		const count = this.headers[index + 1];
		if (count === this.headers[index + 2]) {
			this.grow(index, count);
		}
		this.rows[slot] = count;
		this.slots[this.headers[index] + count] = slot;
		this.headers[index + 1] = count + 1;
	}

	remove(leaf, slot) {
		const index = leaf * 3;
		const start = this.headers[index];
		const count = --this.headers[index + 1];
		const row = this.rows[slot];
		const moved = this.slots[start + count];
		this.slots[start + row] = moved;
		this.rows[moved] = row;
	}

	grow(index, count) {
		const from = this.headers[index];
		const bin = Math.log2(count);
		const capacity = count * 2;
		let start = this.free[bin + 1]?.pop();
		if (start === undefined) {
			start = this.used;
			this.used += capacity;
			if (this.used > this.slots.length) {
				const next = new Uint32Array(new this.Buffer(Math.max(this.used, this.slots.length * 2) * 4));
				next.set(this.slots);
				this.slots = next;
				this.pending = [this.headers.buffer, next.buffer];
			}
		}
		this.slots.copyWithin(start, from, from + count);
		(this.free[bin] ??= []).push(from);
		this.headers[index] = start;
		this.headers[index + 2] = capacity;
	}

	forEachSpan(leaf, visit) {
		const index = leaf * 3;
		const start = this.headers[index];
		const count = this.headers[index + 1];
		if (count > 0) {
			visit(this.slots, start, start + count);
		}
	}

	pushChildren(node, stack, length) {
		return pushPackedChildren(this.tree, node, stack, length);
	}

	get bytes() {
		return this.headers.byteLength + this.slots.byteLength + (this.rows?.byteLength ?? 0);
	}
}

// Cache the table plans, not membership. Page counts and rows are live ECS data.
export class RelationshipMembership {
	constructor(registry, tree, nodeIds, InNode, ChildOf, Body, Node) {
		this.registry = registry;
		this.tree = tree;
		this.nodeIds = nodeIds;
		this.inNode = registry.resolveComponentId(InNode);
		this.childOf = registry.resolveComponentId(ChildOf);
		this.body = registry.resolveComponentId(Body);
		this.node = registry.resolveComponentId(Node);
		this.leafPlans = [];
		this.childPlans = [];
	}

	forEachSpan(leaf, visit) {
		let plan = this.leafPlans[leaf];
		if (!plan) {
			const tables = this.registry.getTablesForComponent(createPair(this.inNode, this.nodeIds[this.tree.firstLeaf + leaf]));
			if (!tables) {
				return;
			}
			plan = { tables, entries: [] };
			this.leafPlans[leaf] = plan;
		}
		const { tables, entries } = plan;
		if (entries.length !== tables.size) {
			entries.length = 0;
			for (const id of tables.keys()) {
				const table = this.registry.getTable(id);
				entries.push({ pages: table.pages, column: this.registry.getComponentColumnIndex(this.body, id) });
			}
		}
		for (const { pages, column } of entries) {
			for (const page of pages) {
				const count = page.count;
				if (count > 0) {
					visit(page.columns[column].arrays.slot, 0, count);
				}
			}
		}
	}

	pushChildren(node, stack, length) {
		let children = this.childPlans[node];
		if (!children) {
			children = [];
			const tables = this.registry.getTablesForComponent(createPair(this.childOf, this.nodeIds[node]));
			assert(tables, 'Internal octree node has no child relationship');
			for (const id of tables.keys()) {
				const column = this.registry.getComponentColumnIndex(this.node, id);
				for (const page of this.registry.getTable(id).pages) {
					const ordinals = page.columns[column].arrays.ordinal;
					for (let i = 0, end = page.count; i < end; i++) {
						children.push(ordinals[i]);
					}
				}
			}
			assert(children.length === 8, 'Octree node must have eight children');
			this.childPlans[node] = children;
		}
		for (const child of children) {
			stack[length++] = child;
		}
		return length;
	}
}

export const makeBounds = (tree) => {
	const bounds = new Float32Array(tree.nodes * 4);
	forEachNode(tree, (node, _parent, x, y, z, width) => bounds.set([x, y, z, width], node * 4));
	return bounds;
};
