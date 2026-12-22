import type { GridLayer3 } from './grid-layer3';
import { gridRow } from './grid-storage3';

/** Adjacent cells share a sequential scan of their packed memberships. */
const BLOCK_SHIFT = 2;
const BLOCK_SIZE = 1 << BLOCK_SHIFT;

/**
 * @internal
 *
 * Caches the union of category bits in each visited grid cell. Readers share
 * the published memberships but keep scratch local, so parallel queries never
 * write to one another's storage. An empty cell has a valid zero mask.
 */
export class GridCellMasks3 {
	readonly #masks: Uint32Array;
	readonly #ready: Uint8Array;
	#revision = -1;

	/** Allocates one mask per cell and one validity byte per block. */
	constructor(private readonly layer: GridLayer3) {
		this.#masks = new Uint32Array(layer.region.count);
		this.#ready = new Uint8Array(Math.ceil(layer.region.count / BLOCK_SIZE));
	}

	/** Invalidates blocks on the first filtered query after a relevant publication. */
	public refresh(revision: number): void {
		if (revision !== this.#revision) {
			this.#ready.fill(0);
			this.#revision = revision;
		}
	}

	/** Returns whether any packed member carries at least one requested bit. */
	public matches(cell: number, mask: number): boolean {
		const block = cell >>> BLOCK_SHIFT;
		if (!this.#ready[block]) {
			this.#collect(block);
		}
		return (this.#masks[cell] & mask) !== 0;
	}

	/**
	 * Rejects only cells already known to have no matches. A full overlap
	 * pass visits each cell once, so scanning it to fill a missing mask
	 * would duplicate work in the pair loop.
	 */
	public excludes(cell: number, mask: number): boolean {
		return !!this.#ready[cell >>> BLOCK_SHIFT] && (this.#masks[cell] & mask) === 0;
	}

	/** Includes every membership, even when a box spans several cells. */
	#collect(block: number): void {
		const { offsets, ends, packed, rows } = this.layer;
		const first = block * BLOCK_SIZE;
		const limit = Math.min(first + BLOCK_SIZE, this.#masks.length);
		for (let cell = first; cell < limit; cell++) {
			const end = ends[cell];
			let union = 0;
			for (let i = offsets[cell]; i < end; i++) {
				union |= rows.masks[gridRow(packed[i])];
			}
			this.#masks[cell] = union;
		}
		this.#ready[block] = 1;
	}
}
