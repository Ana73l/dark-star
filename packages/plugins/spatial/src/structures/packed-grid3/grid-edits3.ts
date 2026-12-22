import { allocateGridBuffer, GRID_OVERFLOW, GRID_ROW_STRIDE } from './grid-storage3';
import type { GridRegion3 } from './grid-storage3';

/** @internal Marks a row added to or removed from the dense tail, outside all valid cell addresses. */
export const GRID_ABSENT = 0xffff_fffe;

/**
 * @internal
 *
 * Each collecting partition owns a bounded list of (cell, packed entry) edits.
 * A complemented cell number denotes removal. Word zero holds the next write
 * position, or zero when a full recount and pack is cheaper or required.
 * Only compact handles are eligible. No space is reserved per possible overlap.
 */
export function gridEdits(rows: number, previous: Uint32Array): Uint32Array {
	// Reserve edits in blocks so individual spawns don't repeatedly resize the shared log.
	const length = 1 + 64 * Math.max(1, Math.ceil(rows / 512));
	return previous.length >= length ? previous : new Uint32Array(allocateGridBuffer(length * 4));
}

/**
 * Records the previous and current memberships of a changed row. The minimum
 * cell retains its entry when only the span changes. Each other membership
 * carries the same continuation bits as a full pack.
 */
export function recordGridEdit(
	edits: Uint32Array,
	region: GridRegion3,
	row: number,
	previous: number,
	oldSpan: number,
	cell: number,
	span: number
): void {
	let next = edits[0];
	if (!next) {
		return;
	}
	if (previous === GRID_OVERFLOW || cell < 0) {
		edits[0] = 0;
		return;
	}

	const entry = row * GRID_ROW_STRIDE;
	if (cell !== previous) {
		// Appended rows have no previous cell. Truncated rows only remove memberships.
		const words = previous === GRID_ABSENT || cell === GRID_ABSENT ? 2 : 4;
		if (next + words > edits.length) {
			edits[0] = 0;
			return;
		}
		if (previous !== GRID_ABSENT) {
			edits[next++] = ~previous;
			edits[next++] = entry;
		}
		if (cell !== GRID_ABSENT) {
			edits[next++] = cell;
			edits[next++] = entry;
		}
	}

	edits[0] = next;
	if (oldSpan) {
		recordSpan(edits, region, entry, previous, oldSpan, cell === previous ? span : 0, true);
	}
	if (span && edits[0]) {
		recordSpan(edits, region, entry, cell, span, cell === previous ? oldSpan : 0, false);
	}
}

/** Appends all secondary cells of a box, stopping at the partition's edit budget. */
function recordSpan(
	edits: Uint32Array,
	region: GridRegion3,
	entry: number,
	cell: number,
	span: number,
	shared: number,
	remove: boolean
): void {
	const sx = span & 63,
		sy = (span >>> 6) & 63,
		sz = span >>> 12;
	const sharedX = shared & 63,
		sharedY = (shared >>> 6) & 63,
		sharedZ = shared >>> 12;
	let next = edits[0];
	for (let z = 0; z <= sz; z++) {
		for (let y = 0; y <= sy; y++) {
			const base = cell + (z * region.height + y) * region.width;
			const first = z <= sharedZ && y <= sharedY ? sharedX + 1 : 0;
			for (let x = first; x <= sx; x++) {
				if (next === edits.length) {
					edits[0] = 0;
					return;
				}
				edits[next++] = remove ? ~(base + x) : base + x;
				edits[next++] = entry + ((x ? 1 : 0) | (y ? 2 : 0) | (z ? 4 : 0));
			}
		}
	}
	edits[0] = next;
}

/**
 * Updates the owning partition's histogram before merge. This remains correct
 * if another job runs out of space and the whole layer has to repack.
 */
export function applyGridCounts(edits: Uint32Array, counts: Uint32Array): void {
	const end = edits[0];
	for (let i = 1; i < end; i += 2) {
		const cell = edits[i] | 0;
		if (cell < 0) {
			counts[~cell]--;
		} else {
			counts[cell]++;
		}
	}
}

/**
 * Simulates the ordered edits using main-thread scratch before dispatching any
 * writes. Repack the layer if a cell needs more room or shifting crowded cells
 * would move too many entries. Removing a boundary cell can leave the occupied
 * envelope conservative until the next pack.
 */
export function canPatchGrid(
	logs: readonly Uint32Array[],
	partitions: number,
	offsets: Uint32Array,
	ends: Uint32Array,
	region: GridRegion3,
	extent: Float64Array,
	budget: number
): boolean {
	for (let part = 0; part < partitions; part++) {
		const edits = logs[part];
		const limit = edits[0];
		for (let i = 1; i < limit; i += 2) {
			const code = edits[i] | 0;
			const cell = code < 0 ? ~code : code;
			const end = ends[cell];
			budget -= end - offsets[cell];
			if (budget < 0 || (code >= 0 && end === offsets[cell + 1])) {
				return false;
			}
			ends[cell] = end + (code < 0 ? -1 : 1);
			if (end === offsets[cell]) {
				const line = Math.floor(cell / region.width);
				const x = region.minX + (cell % region.width);
				const y = region.minY + (line % region.height);
				const z = region.minZ + Math.floor(line / region.height);
				extent[0] = Math.min(extent[0], x);
				extent[1] = Math.min(extent[1], y);
				extent[2] = Math.min(extent[2], z);
				extent[3] = Math.max(extent[3], x);
				extent[4] = Math.max(extent[4], y);
				extent[5] = Math.max(extent[5], z);
			}
		}
	}
	return true;
}

/**
 * Splits cells into disjoint stripes. Each job consumes all edits for its
 * own cells in source order, preserving sorted handles and partition ends.
 * Adjacent cursors share a cache line, so assign them to the same worker.
 */
export function patchGridCells(
	logs: readonly Uint32Array[],
	partitions: number,
	offsets: Uint32Array,
	cursors: readonly Uint32Array[],
	packed: Uint32Array | Float64Array,
	job: number
): void {
	const ends = cursors[partitions - 1];
	for (let part = 0; part < partitions; part++) {
		const edits = logs[part];
		const limit = edits[0];
		const starts = part ? cursors[part - 1] : offsets;
		for (let i = 1; i < limit; i += 2) {
			const code = edits[i] | 0;
			const cell = code < 0 ? ~code : code;
			if ((cell >>> 4) % partitions !== job) {
				continue;
			}
			const entry = edits[i + 1];
			const end = ends[cell];
			let slot = starts[cell];
			const stop = cursors[part][cell];
			while (slot < stop && packed[slot] < entry) {
				slot++;
			}
			if (code < 0) {
				for (let j = slot; j + 1 < end; j++) {
					packed[j] = packed[j + 1];
				}
			} else {
				for (let j = end; j > slot; j--) {
					packed[j] = packed[j - 1];
				}
				packed[slot] = entry;
			}
			const delta = code < 0 ? -1 : 1;
			for (let j = part; j < partitions; j++) {
				cursors[j][cell] += delta;
			}
		}
	}
}
