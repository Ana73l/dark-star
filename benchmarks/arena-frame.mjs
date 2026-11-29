import { IS_WORKER } from '../packages/ecs/dist/esm/index.js';

export const makeArenaFrame = (side, count, shapeCount, workers) => {
	const jobs = Math.max(1, Math.min(workers * 2, Math.ceil(count / 8192)));
	const bandHeight = Math.ceil(side / jobs);
	const bandCells = bandHeight * side;
	const bandCount = Math.ceil(side / bandHeight);
	const rangeSize = Math.ceil(count / jobs);
	const rangeCount = Math.ceil(count / rangeSize);
	const cells = side * side;
	const shapeOffsets = new Uint32Array(shapeCount);
	let shapeOffset = 0;
	for (let shape = 0; shape < shapeCount; shape++) {
		shapeOffsets[shape] = shapeOffset;
		shapeOffset += Math.ceil((count - shape) / shapeCount);
	}

	let pending;
	const frame = {
		bandCells,
		rangeSize,
		shapeOffsets,
		drainChanges() {
			const buffer = pending;
			pending = undefined;
			return buffer;
		},
		applyChanges(buffer) {
			let byteOffset = 0;
			const view = (Type, length) => {
				const result = new Type(buffer, byteOffset, length);
				byteOffset += result.byteLength;
				return result;
			};

			frame.packTimes = view(Float64Array, bandCount * 2);
			frame.extractTimes = view(Float64Array, rangeCount * 2);
			frame.bandEnds = view(Uint32Array, bandCount + 1);
			frame.cellEnds = view(Uint32Array, cells + 1);
			frame.visible = view(Uint32Array, rangeCount);
			frame.slots = view(Uint32Array, count);
			frame.bodyCells = view(Uint32Array, count);
			frame.byBand = view(Uint32Array, count);
			frame.x = view(Float32Array, count);
			frame.y = view(Float32Array, count);
			frame.packedX = view(Float32Array, count);
			frame.packedY = view(Float32Array, count);
			frame.packedSlots = view(Uint32Array, count);
			frame.points = view(Float32Array, count * 3);
		}
	};
	frame.packers = Array.from({ length: bandCount }, (_, band) => () => packBand(frame, band));
	frame.extractors = Array.from({ length: rangeCount }, (_, range) => () => extractRange(frame, range, side / 2));

	if (!IS_WORKER) {
		const bytes = (bandCount + rangeCount) * 16 + (bandCount + cells + rangeCount + 2 + 11 * count) * 4;
		const buffer = workers > 0 ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);
		frame.applyChanges(buffer);
		for (let slot = 0; slot < count; slot++) {
			frame.slots[shapeOffsets[slot % shapeCount] + (slot / shapeCount | 0)] = slot;
		}
		if (workers > 0) {
			pending = buffer;
		}
	}

	return frame;
};

export const groupBodies = ({ bodyCells, bandCells, bandEnds, byBand }) => {
	bandEnds.fill(0);
	for (let body = 0; body < bodyCells.length; body++) {
		bandEnds[(bodyCells[body] / bandCells | 0) + 1]++;
	}

	// Each bucket starts at its prefix sum and ends at the scatter cursor.
	let offset = 0;
	for (let band = 1; band < bandEnds.length; band++) {
		const count = bandEnds[band];
		bandEnds[band] = offset;
		offset += count;
	}
	for (let body = 0; body < bodyCells.length; body++) {
		const band = bodyCells[body] / bandCells | 0;
		byBand[bandEnds[band + 1]++] = body;
	}
};

const packBand = (frame, band) => {
	const { x, y, slots, bodyCells, byBand, bandCells, bandEnds, cellEnds, packedX, packedY, packedSlots, packTimes } = frame;
	packTimes[2 * band] = performance.timeOrigin + performance.now();
	const first = bandEnds[band];
	const last = bandEnds[band + 1];
	// Keep cellEnds[0] as the sentinel and let each band write its own cell ends.
	const firstCell = band * bandCells + 1;
	const lastCell = Math.min(firstCell + bandCells, cellEnds.length);
	cellEnds.fill(0, firstCell, lastCell);
	for (let index = first; index < last; index++) {
		cellEnds[bodyCells[byBand[index]] + 1]++;
	}

	let offset = first;
	for (let cell = firstCell; cell < lastCell; cell++) {
		const count = cellEnds[cell];
		cellEnds[cell] = offset;
		offset += count;
	}
	for (let index = first; index < last; index++) {
		const body = byBand[index];
		const row = cellEnds[bodyCells[body] + 1]++;
		packedX[row] = x[body];
		packedY[row] = y[body];
		packedSlots[row] = slots[body];
	}
	packTimes[2 * band + 1] = performance.timeOrigin + performance.now();
};

const extractRange = (frame, range, viewport) => {
	const { x, y, slots, points, rangeSize, visible, extractTimes } = frame;
	extractTimes[2 * range] = performance.timeOrigin + performance.now();
	const start = range * rangeSize;
	const end = Math.min(start + rangeSize, x.length);
	let offset = start * 3;
	for (let body = start; body < end; body++) {
		const px = x[body];
		const py = y[body];
		if (px < viewport && py < viewport) {
			points[offset++] = 2 * px / viewport - 1;
			points[offset++] = 2 * py / viewport - 1;
			points[offset++] = slots[body] & 1;
		}
	}
	visible[range] = offset - start * 3;
	extractTimes[2 * range + 1] = performance.timeOrigin + performance.now();
};

export const collectPoints = ({ points, rangeSize, visible }, vertices) => {
	let offset = 0;
	for (let range = 0; range < visible.length; range++) {
		const from = range * rangeSize * 3;
		const length = visible[range];
		vertices.set(points.subarray(from, from + length), offset);
		offset += length;
	}

	return offset / 3;
};

export const jobSpan = (times) => {
	let start = Infinity;
	let end = -Infinity;
	for (let job = 0; job < times.length; job += 2) {
		start = Math.min(start, times[job]);
		end = Math.max(end, times[job + 1]);
	}

	return Math.max(0, end - start);
};
