import { LOOSE, cellOf } from './spatial-index.mjs';

export const MAX_EXTENT = 0.125;
export const NO_CONTACT = 0xffffffff;

// The depth stays in double precision until the best contact is chosen.
export const contactGeometry = (normal, dx, dy, dz, distance, half, radial, zeroSign, minimumDepth = 0) => {
	if (half > 0) {
		const x = dx - Math.max(-half, Math.min(half, dx));
		const y = dy - Math.max(-half, Math.min(half, dy));
		const z = dz - Math.max(-half, Math.min(half, dz));
		if (x !== 0 || y !== 0 || z !== 0) {
			dx = x;
			dy = y;
			dz = z;
			distance -= half;
			radial = true;
		}
	}

	if (radial) {
		const squared = dx * dx + dy * dy + dz * dz;
		if (squared >= distance * distance) {
			return 0;
		}
		const length = Math.sqrt(squared);
		const depth = distance - length;
		if (depth < minimumDepth) {
			return depth;
		}
		if (length > 0) {
			normal.x = dx / length;
			normal.y = dy / length;
			normal.z = dz / length;
		} else {
			normal.x = zeroSign;
			normal.y = 0;
			normal.z = 0;
		}
		return depth;
	}

	const ax = Math.abs(dx);
	const ay = Math.abs(dy);
	const az = Math.abs(dz);
	normal.x = normal.y = normal.z = 0;
	if (ax >= ay && ax >= az) {
		normal.x = dx === 0 ? zeroSign : Math.sign(dx);
		return distance - ax;
	}
	if (ay >= az) {
		normal.y = dy === 0 ? zeroSign : Math.sign(dy);
		return distance - ay;
	}
	normal.z = dz === 0 ? zeroSign : Math.sign(dz);
	return distance - az;
};

// Test unsigned axis distances first. Response reconstructs the winning normal with signed deltas.
export const contactDepth = (x, y, z, separation, distance, half, radial) => {
	if (half > 0 && separation > half) {
		x = Math.max(0, x - half);
		y = Math.max(0, y - half);
		z = Math.max(0, z - half);
		distance -= half;
		radial = true;
	}
	if (radial) {
		const squared = x * x + y * y + z * z;
		return squared < distance * distance ? distance - Math.sqrt(squared) : 0;
	}
	return distance - separation;
};

export const contactNormal = (normal, { x, y, z, extent, box }, slot, other, zeroSign = slot < other ? -1 : 1) => {
	const a = extent[slot];
	const b = extent[other];
	const ab = box[slot];
	const bb = box[other];
	const half = ab === bb ? 0 : ab ? a : b;
	contactGeometry(normal, x[slot] - x[other], y[slot] - y[other], z[slot] - z[other], a + b,
		half, !ab && !bb, zeroSign);
};

const BIN_SIDE = 4;
const BIN_SCALE = BIN_SIDE / (1 + 2 * LOOSE);
const binOf = (value) => Math.max(0, Math.min(BIN_SIDE - 1, value | 0));

// A worker refines a leaf on first use each tick. These temporary bins are
// filled from the live relationship pages or packed spans and reused in place.
class LeafBins {

	constructor(frame, x, y, z) {
		this.frame = frame;
		this.x = x - LOOSE;
		this.y = y - LOOSE;
		this.z = z - LOOSE;
		this.ends = new Uint32Array(BIN_SIDE ** 3);
		this.slots = new Uint32Array(16);
		this.keys = new Uint8Array(16);
		this.ordered = new Uint32Array(16);
		this.length = 0;
		this.append = this.append.bind(this);
	}

	append(slots, start, end) {
		const size = this.length + end - start;
		if (size > this.slots.length) {
			const capacity = 2 ** Math.ceil(Math.log2(size));
			const source = new Uint32Array(capacity);
			const keys = new Uint8Array(capacity);
			source.set(this.slots);
			keys.set(this.keys);
			this.slots = source;
			this.keys = keys;
			this.ordered = new Uint32Array(capacity);
		}
		const { x, y, z } = this.frame;
		for (let row = start; row < end; row++) {
			const slot = slots[row];
			const a = binOf((x[slot] - this.x) * BIN_SCALE);
			const b = binOf((y[slot] - this.y) * BIN_SCALE);
			const c = binOf((z[slot] - this.z) * BIN_SCALE);
			const bin = cellOf(BIN_SIDE, a, b, c);
			this.ends[bin]++;
			this.keys[this.length] = bin;
			this.slots[this.length++] = slot;
		}
	}

	update(membership, leaf, epoch) {
		this.epoch = epoch;
		this.length = 0;
		this.ends.fill(0);
		membership.forEachSpan(leaf, this.append);
		let next = 0;
		for (let bin = 0; bin < this.ends.length; bin++) {
			const count = this.ends[bin];
			this.ends[bin] = next;
			next += count;
		}
		for (let i = 0; i < this.length; i++) {
			this.ordered[this.ends[this.keys[i]]++] = this.slots[i];
		}
	}

	scan(search, radius) {
		if (this.length === 0) {
			return;
		}
		const { ends, ordered } = this;
		const x = search.x - this.x;
		const y = search.y - this.y;
		const z = search.z - this.z;
		const x0 = binOf((x - radius) * BIN_SCALE);
		const x1 = binOf((x + radius) * BIN_SCALE);
		const y0 = binOf((y - radius) * BIN_SCALE);
		const y1 = binOf((y + radius) * BIN_SCALE);
		const z0 = binOf((z - radius) * BIN_SCALE);
		const z1 = binOf((z + radius) * BIN_SCALE);
		for (let c = z0; c <= z1; c++) {
			for (let b = y0; b <= y1; b++) {
				const first = cellOf(BIN_SIDE, x0, b, c);
				const begin = first === 0 ? 0 : ends[first - 1];
				const end = ends[first + x1 - x0];
				if (begin < end) {
					search.scan(ordered, begin, end);
				}
			}
		}
	}
}

// Find the deepest contact for each body, with slot order breaking ties.
// Both indexes only supply candidate spans. The narrow phase is identical.
export class ContactSearch {

	constructor(frame, side, membership) {
		this.frame = frame;
		this.side = side;
		this.membership = membership;
		this.leaves = [];
		this.normal = { x: 0, y: 0, z: 0 };
	}

	start(slot) {
		this.slot = slot;
		this.x = this.frame.x[slot];
		this.y = this.frame.y[slot];
		this.z = this.frame.z[slot];
		this.extent = this.frame.extent[slot];
		this.box = this.frame.box[slot];
		this.depth = 0;
		this.other = NO_CONTACT;
		this.nx = 0;
		this.ny = 0;
		this.nz = 0;
	}

	find(slot) {
		this.start(slot);
		const { side, frame, membership, x, y, z } = this;
		const radius = this.extent + MAX_EXTENT;
		const pad = radius + LOOSE;
		const epoch = frame.epoch[0];
		const x0 = Math.max(0, Math.floor(x - pad));
		const y0 = Math.max(0, Math.floor(y - pad));
		const z0 = Math.max(0, Math.floor(z - pad));
		const x1 = Math.min(side - 1, (x + pad) | 0);
		const y1 = Math.min(side - 1, (y + pad) | 0);
		const z1 = Math.min(side - 1, (z + pad) | 0);

		// For a fixed-depth tree, directly addressing intersecting leaves avoids
		// visiting the same internal nodes for every small collision bound.
		for (let c = z0; c <= z1; c++) {
			for (let b = y0; b <= y1; b++) {
				let leaf = cellOf(side, x0, b, c);
				for (let a = x0; a <= x1; a++, leaf++) {
					const bins = this.leaves[leaf] ??= new LeafBins(frame, a, b, c);
					if (bins.epoch !== epoch) {
						bins.update(membership, leaf, epoch);
					}
					bins.scan(this, radius);
				}
			}
		}
	}

	scan(slots, start, end) {
		const { frame, x, y, z, extent, slot } = this;
		const { x: xs, y: ys, z: zs, extent: extents } = frame;
		const limit = extent + MAX_EXTENT;
		for (let row = start; row < end; row++) {
			const other = slots[row];
			const dx = x - xs[other];
			if (dx <= -limit || dx >= limit) {
				continue;
			}
			const dy = y - ys[other];
			if (dy <= -limit || dy >= limit) {
				continue;
			}
			const dz = z - zs[other];
			if (dz <= -limit || dz >= limit || other === slot) {
				continue;
			}
			const distance = extent + extents[other];
			if (dx > -distance && dx < distance && dy > -distance && dy < distance && dz > -distance && dz < distance) {
				this.contact(other, dx, dy, dz, distance);
			}
		}
	}

	contact(other, dx, dy, dz, distance) {
		const box = this.frame.box[other];
		const half = box === this.box ? 0 : box ? this.frame.extent[other] : this.extent;
		const depth = contactGeometry(this.normal, dx, dy, dz, distance, half, !box && !this.box, this.slot < other ? -1 : 1);
		if (depth > 0 && (depth > this.depth || (depth === this.depth && other < this.other))) {
			this.depth = depth;
			this.other = other;
			this.nx = this.normal.x;
			this.ny = this.normal.y;
			this.nz = this.normal.z;
		}
	}
}
