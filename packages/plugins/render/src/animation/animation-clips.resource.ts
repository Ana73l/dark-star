import type { AssetId } from '@dark-star/assets';
import { Assets } from '@dark-star/assets/ecs';
import { resource } from '@dark-star/ecs';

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
interface ClipStorage {
	readonly owners: Uint32Array;
	readonly durations: Float64Array;
}

const INITIAL_CAPACITY = 16;

const allocate = (capacity: number): ClipStorage => {
	const Buffer = typeof SharedArrayBuffer === 'undefined' ? ArrayBuffer : SharedArrayBuffer;

	return {
		owners: new Uint32Array(new Buffer(capacity * Uint32Array.BYTES_PER_ELEMENT)),
		durations: new Float64Array(new Buffer(capacity * Float64Array.BYTES_PER_ELEMENT))
	};
};

/**
 * Publishes immutable snapshots of the clip registry at ECS sync points.
 *
 * @remarks
 * Several loads or unloads before the next drain share a single pending copy.
 * A worker reading the old snapshot never sees an owner from one revision and
 * a duration from another. Pixel data and animation tracks stay in their stores.
 *
 * @internal
 */
export class ClipLibrary implements AnimationClipLibrary {
	#storage = allocate(0);
	#pending = false;

	/** Borrow the current columns once per system invocation. */
	public static storage(library: AnimationClipLibrary): ClipStorage {
		return (library as ClipLibrary).#storage;
	}

	/** Update the main world's next snapshot after a successful load or unload. */
	public static set(
		library: AnimationClipLibrary,
		id: AssetId,
		owner: AssetId,
		duration: number
	): void {
		const target = library as ClipLibrary;
		const previous = target.#storage;

		if (!target.#pending || id >= previous.owners.length) {
			let capacity = previous.owners.length || INITIAL_CAPACITY;
			while (capacity <= id) {
				capacity *= 2;
			}

			const next = allocate(capacity);
			next.owners.set(previous.owners);
			next.durations.set(previous.durations);
			target.#storage = next;
			target.#pending = true;
		}

		target.#storage.owners[id] = owner;
		target.#storage.durations[id] = duration;
	}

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

	/** Install a complete pair of columns on a worker. */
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
