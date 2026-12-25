import type { AssetId } from '@dark-star/assets';
import { Assets } from '@dark-star/assets/ecs';
import { resource } from '@dark-star/ecs';

import type { BakedClip } from './baked-bones';

/**
 * Read-only metadata for clips loaded by the current world.
 *
 * @remarks
 * IDs refer to registrations in this world's asset manager. A single clip can
 * drive many entities, each with its own start time and playback rate. All
 * durations use the authored rate, independent of the entity's speed.
 */
export interface AnimationClipLibrary {
	/** Returns true while a usable clip with this ID is loaded. */
	has(id: AssetId): boolean;

	/** Returns the base sprite or model ID, or zero for an unavailable clip. */
	owner(id: AssetId): AssetId;

	/** Returns the authored length in seconds, or zero for an unavailable clip. */
	duration(id: AssetId): number;
}

/** @internal Dense columns shared by the transition system and worker replicas. */
export interface ClipStorage {
	readonly owners: Uint32Array;
	readonly durations: Float64Array;
	readonly offsets: Uint32Array;
	readonly intervals: Uint32Array;
	readonly strides: Uint32Array;
	readonly times: (Float64Array | undefined)[];
}

const INITIAL_CAPACITY = 16;

const allocate = (capacity: number, times: ClipStorage['times'] = []): ClipStorage => {
	const Buffer = typeof SharedArrayBuffer === 'undefined' ? ArrayBuffer : SharedArrayBuffer;

	return {
		owners: new Uint32Array(new Buffer(capacity * Uint32Array.BYTES_PER_ELEMENT)),
		durations: new Float64Array(new Buffer(capacity * Float64Array.BYTES_PER_ELEMENT)),
		offsets: new Uint32Array(new Buffer(capacity * Uint32Array.BYTES_PER_ELEMENT)),
		intervals: new Uint32Array(new Buffer(capacity * Uint32Array.BYTES_PER_ELEMENT)),
		strides: new Uint32Array(new Buffer(capacity * Uint32Array.BYTES_PER_ELEMENT)),
		times
	};
};

/**
 * @internal
 *
 * Publishes immutable snapshots of the clip registry at ECS sync points.
 *
 * @remarks
 * Several loads or unloads before the next drain share a single pending copy.
 * A worker reading the old snapshot never sees an owner from one revision and
 * a duration from another. Pixel data and animation tracks stay in their stores.
 */
export class ClipLibrary implements AnimationClipLibrary {
	/** Borrow the current columns once per system invocation. */
	public static storage(library: AnimationClipLibrary): ClipStorage {
		return (library as ClipLibrary).#storage;
	}

	/** Update the main world's next snapshot after a successful load or unload. */
	public static set(
		library: AnimationClipLibrary,
		id: AssetId,
		owner: AssetId,
		duration: number,
		baked?: BakedClip
	): void {
		const target = library as ClipLibrary;
		const previous = target.#storage;

		if (!target.#pending || id >= previous.owners.length) {
			let capacity = previous.owners.length || INITIAL_CAPACITY;
			while (capacity <= id) {
				capacity *= 2;
			}

			const next = allocate(capacity, previous.times.slice());
			next.owners.set(previous.owners);
			next.durations.set(previous.durations);
			next.offsets.set(previous.offsets);
			next.intervals.set(previous.intervals);
			next.strides.set(previous.strides);
			target.#storage = next;
			target.#pending = true;
		}

		target.#storage.owners[id] = owner;
		target.#storage.durations[id] = duration;
		target.#storage.offsets[id] = baked?.offset ?? 0;
		target.#storage.intervals[id] = baked ? baked.frameCount - 1 : 0;
		target.#storage.strides[id] = baked?.stride ?? 0;
		target.#storage.times[id] = baked?.times;
	}

	/** Owner IDs and clip durations indexed by the world-local asset ID. */
	#storage = allocate(0);

	/** True while the next snapshot can still accept changes before publication. */
	#pending = false;

	/** {@inheritDoc AnimationClipLibrary.has} */
	public has(id: AssetId): boolean {
		return !!this.#storage.owners[id];
	}

	/** {@inheritDoc AnimationClipLibrary.owner} */
	public owner(id: AssetId): AssetId {
		return this.#storage.owners[id] ?? 0;
	}

	/** {@inheritDoc AnimationClipLibrary.duration} */
	public duration(id: AssetId): number {
		return this.#storage.durations[id] ?? 0;
	}

	/** Publish only after clip membership changes. */
	public drainChanges(): ClipStorage | undefined {
		if (this.#pending) {
			this.#pending = false;

			return this.#storage;
		}
	}

	/** Install all playback columns together so frame addresses and owners stay in sync. */
	public applyChanges(storage: ClipStorage): void {
		this.#storage = storage;
	}
}

/**
 * World-local clip metadata installed by `Render()`.
 *
 * @remarks
 * Pass `read(AnimationClips)` to gameplay systems on main or workers. Use
 * `clips.has(id)` to distinguish a missing clip from a zero-duration pose.
 * The renderer publishes changes automatically when assets load or unload.
 */
export const AnimationClips = resource((): AnimationClipLibrary => new ClipLibrary(), {
	mainThreadOnly: false,
	// Loading or unloading a clip through Assets also updates this index.
	conflictsWith: (other, access) => Assets.conflictsWith(other, access)
});
