import { assert } from '@dark-star/misc';
import { createPair, isPairComponent, SpawnSelections } from '@dark-star/entities';
import type {
	Component, ComponentId, ComponentWriteData, EntityId, PairComponent, Registry,
	SpawnDefinition, SpawnSelection, SpawnShape, TableTransitionRecorder
} from '@dark-star/entities';

import { CommandPayloadCodec, NO_PAYLOAD } from './command-payloads';
import { CommandType, MAX_COMMAND_BYTES } from './command-types';
import type { ComponentResolver } from './command-types';
import { ComponentEditList } from './component-edits';
import { COMPONENT_BYTES, decodeComponent, encodeComponent } from './component-packet';
import { SpawnBatch, SpawnLayout } from './spawn-batch';

/**
 * @internal
 *
 * Final additions, removals, or destruction for a single entity within the stream.
 */
type EntityDiff = {
	/**
	 * Final component additions and field values after coalescing.
	 */
	attach?: ComponentEditList;
	/**
	 * Final component removals after coalescing.
	 */
	detach?: ComponentEditList;
	/**
	 * Whether destruction supersedes component edits for this entity.
	 */
	destroy: boolean;
};

/**
 * @internal
 *
 * Byte size of the packet header holding record count and stride.
 */
const COMMAND_HEADER_BYTES = 8;

/**
 * @internal
 *
 * Largest batch size encodable in a spawn record's unsigned 32-bit count.
 */
const MAX_SPAWN_COUNT = 0xffff_ffff;

/**
 * @internal
 *
 * Byte width of one fixed-size command record.
 */
const COMMAND_STRIDE_BYTES = 24;
/**
 * @internal
 *
 * Byte offset of the operation code within a command record.
 */
const COMMAND_TYPE_OFFSET = 0;
/**
 * @internal
 *
 * Byte offset of the payload address or spawn data offset within a record.
 */
const COMMAND_PAYLOAD_OFFSET = 4;
/**
 * @internal
 *
 * Byte offset of the encoded entity ID within a command record.
 */
const COMMAND_ENTITY_OFFSET = 8;
/**
 * @internal
 *
 * Byte offset of the component ID or bulk spawn count within a record.
 */
const COMMAND_COMPONENT_OFFSET = 16;
/**
 * @internal
 *
 * Byte offset of the number of shape components in a bulk spawn record.
 */
const SPAWN_COMPONENT_COUNT_OFFSET = 20;
/**
 * @internal
 *
 * Byte order used for the command packet's integer fields.
 */
const LITTLE_ENDIAN = true;

/**
 * @internal
 *
 * Records command order and compacts edits before applying or encoding them.
 *
 * @remarks Storage is reused between commits. Temporary spawn IDs identify rows before the
 *   authoritative registry allocates live IDs.
 */
export class CommandStream {
	/**
	 * @private
	 *
	 * Operation codes in original recording order.
	 */
	#types: CommandType[] = [];
	/**
	 * @private
	 *
	 * Entity IDs stored alongside the operation codes.
	 */
	#entities: EntityId[] = [];
	/**
	 * @private
	 *
	 * Component descriptors in the order used by this operation.
	 */
	#components: (Component | ComponentId | undefined)[] = [];
	/**
	 * @private
	 *
	 * Component field values supplied for the operation.
	 */
	#data: (ComponentWriteData<any> | SpawnBatch | undefined)[] = [];
	/**
	 * @private
	 *
	 * Codec for encoding partial component writes and decoding worker payload pages.
	 */
	readonly #payloads = new CommandPayloadCodec();
	/**
	 * @private
	 *
	 * Coalesced edits indexed by entity ID in first-edit order.
	 */
	#diffs: Map<EntityId, EntityDiff> = new Map();
	/**
	 * @private
	 *
	 * One descriptor per distinct pair in the outgoing worker packet. Ordinary
	 * commands keep their fixed-size records and never allocate this map.
	 */
	#workerPairs?: Map<ComponentId, { pair: PairComponent; offset: number }>;
	/**
	 * @private
	 *
	 * Reusable coalesced edit records retained between collections.
	 */
	#diffPool: EntityDiff[] = [];
	/**
	 * @private
	 *
	 * Number of pooled entity diffs used by the current collection.
	 */
	#diffCount = 0;
	/**
	 * @private
	 *
	 * Temporary spawn IDs and staged batches in recording order.
	 */
	#spawned: (EntityId | SpawnBatch)[] = [];
	/**
	 * @private
	 *
	 * Cached initializer column layouts by reusable spawn shape.
	 */
	readonly #spawnLayouts = new WeakMap<SpawnDefinition, SpawnLayout>();

	/** @private Prevalidated component offsets for the last selection on each recipe. */
	readonly #selections = new SpawnSelections();
	/**
	 * @private
	 *
	 * Reusable staged spawn batches.
	 */
	readonly #spawnPool: SpawnBatch[] = [];
	/**
	 * @private
	 *
	 * Number of active staged batch objects in the pool.
	 */
	#spawnCount = 0;
	/**
	 * @private
	 *
	 * Whether a callback or commit currently owns the stream and prevents writes.
	 */
	#locked = false;
	/**
	 * @private
	 *
	 * Next negative ID reserved for deferred creation in this stream.
	 */
	#nextTempId: bigint = -1n;

	/**
	 * Reports the number of recorded command entries.
	 *
	 * @returns The number of unflushed records.
	 */
	public get length(): number {
		return this.#types.length;
	}

	/**
	 * Exposes the operation code column of the stream.
	 *
	 * @returns Operation codes in recording order.
	 */
	public get types(): readonly CommandType[] {
		return this.#types;
	}

	/**
	 * Exposes the entity ID column of the stream.
	 *
	 * @returns Entity IDs aligned with the operation codes.
	 */
	public get entities(): readonly EntityId[] {
		return this.#entities;
	}

	/**
	 * Exposes the component selection recorded for each command.
	 *
	 * @returns Component descriptors or IDs for component edits, with undefined for other commands.
	 */
	public get components(): readonly (Component | ComponentId | undefined)[] {
		return this.#components;
	}

	/**
	 * Exposes the record payloads before compaction.
	 *
	 * @returns Attachment data or spawn batches aligned with the command records.
	 */
	public get data(): readonly (ComponentWriteData<any> | SpawnBatch | undefined)[] {
		return this.#data;
	}

	/**
	 * Records a spawn and reserves a temporary ID.
	 *
	 * @returns The ID used to edit the entity before commit.
	 */
	public spawn(): EntityId {
		const id = this.#nextTempId;
		this.recordSpawn(id);

		return id;
	}

	/**
	 * Records a spawn with the given temporary ID and advances the allocator if needed.
	 *
	 * @param entityId - Temporary ID reserved for the queued spawn.
	 */
	public recordSpawn(entityId: EntityId): void {
		this.#assertWritable();
		this.#types.push(CommandType.Spawn);
		this.#entities.push(entityId);
		this.#components.push(undefined);
		this.#data.push(undefined);

		if (typeof entityId === 'bigint') {
			if (entityId <= this.#nextTempId) {
				this.#nextTempId = entityId - 1n;
			}
		}
	}

	/**
	 * Records one or more spawns, capturing initializer data in reusable column storage.
	 *
	 * @param shape - Prefab or component list shared by the batch.
	 * @param selection - Selected prefab views or a positional initializer for an array spawn.
	 * @param count - Number of rows to append.
	 * @param initialize - Optional callback writing data to each staged row.
	 * @param bulk - Whether to supply the row's batch index to the initializer.
	 * @returns The first temporary ID reserved for the batch.
	 */
	public spawnBatch(
		shape: SpawnShape, count: number, selection?: readonly SpawnSelection[] | ((...args: any[]) => void),
		bulk = false, initialize?: (...args: any[]) => void
	): EntityId {
		this.#assertWritable();
		const first = this.#nextTempId;
		if (count === 0) {
			return first;
		}

		let descriptor: SpawnDefinition;
		let indices: readonly number[] | undefined;
		if ('layout' in shape) {
			descriptor = shape.layout;
			if (selection || initialize) {
				assert(Array.isArray(selection) && typeof initialize === 'function',
					'Prefab initialization requires a selection and callback');
				indices = this.#selections.resolve(descriptor, selection);
			}
		} else {
			assert(!initialize && (!selection || typeof selection === 'function'),
				'Expected a component list and an optional initializer');
			assert(new Set(shape).size === shape.length, 'A spawn cannot contain duplicate components');
			descriptor = { components: shape.slice() };
			initialize = selection;
		}
		const staged = initialize !== undefined || descriptor.defaults !== undefined;
		const lastIndex = this.length - 1;
		const last = this.#types[lastIndex] === CommandType.SpawnBatch
			? this.#data[lastIndex] as SpawnBatch
			: undefined;
		const reuse = last?.shape === descriptor && last.initialized === staged
			&& last.first - BigInt(last.count) === first;
		// Adjacent uninitialized rows only reserve IDs. No staging, callbacks or lock are needed.
		if (reuse && !staged) {
			last.count += count;
			this.#nextTempId -= BigInt(count);
			return first;
		}

		let layout: SpawnLayout | undefined;
		if (!reuse && staged) {
			layout = this.#spawnLayouts.get(descriptor);
			if (!layout) {
				layout = new SpawnLayout(descriptor);
				this.#spawnLayouts.set(descriptor, layout);
			}
		}

		const batch = reuse ? last : this.#acquireSpawnBatch();
		if (!reuse) {
			batch.reset(descriptor, first, layout);
		}

		const start = batch.count;
		this.#locked = true;
		try {
			batch.append(count, initialize, bulk, indices);
		} finally {
			this.#locked = false;
			this.#nextTempId -= BigInt(batch.count - start);
			if (!reuse) {
				if (batch.count > 0) {
					this.#recordSpawnBatch(batch);
				} else {
					this.#releaseSpawnBatches(this.#spawnCount - 1);
				}
			}
		}

		return first;
	}

	/**
	 * Appends a destruction record for the entity.
	 *
	 * @param entityId - Entity ID including its generation.
	 */
	public destroy(entityId: EntityId): void {
		this.#assertWritable();
		this.#types.push(CommandType.Destroy);
		this.#entities.push(entityId);
		this.#components.push(undefined);
		this.#data.push(undefined);
	}

	/**
	 * Appends a component addition or write record to resolve at commit.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 * @param data - Component field values supplied for the operation.
	 */
	public attach(entityId: EntityId, component: Component | ComponentId, data?: ComponentWriteData<any>): void {
		this.#assertWritable();
		this.#types.push(CommandType.Attach);
		this.#entities.push(entityId);
		this.#components.push(component);
		this.#data.push(data);
	}

	/**
	 * Appends a component removal record to resolve at commit.
	 *
	 * @param entityId - Entity ID including its generation.
	 * @param component - Component descriptor or the registered ID where supported.
	 */
	public detach(entityId: EntityId, component: Component | ComponentId): void {
		this.#assertWritable();
		this.#types.push(CommandType.Detach);
		this.#entities.push(entityId);
		this.#components.push(component);
		this.#data.push(undefined);
	}

	/**
	 * Clears queued records, releases scratch payload references, and resets temporary ID
	 * allocation.
	 */
	public clear(): void {
		this.#assertWritable();
		this.#types.length = 0;
		this.#entities.length = 0;
		this.#components.length = 0;
		this.#data.length = 0;
		this.#nextTempId = -1n;
		this.#resetDiffs();
		this.#releaseSpawnBatches(0);
	}

	/**
	 * Coalesces edits and applies their ordered structural changes through the registry.
	 *
	 * @param registry - Authoritative registry receiving the edits.
	 * @param transitions - Captures table transitions before temporary IDs and edits are cleared.
	 */
	public flush(registry: Registry, transitions?: TableTransitionRecorder): void {
		this.#assertWritable();
		if (this.length === 0) {
			return;
		}

		this.#locked = true;
		try {
			this.#collectDiffs(registry);
			registry.applyEdits(this.#spawned, this.#diffs, transitions);
		} finally {
			this.#locked = false;
			this.clear();
		}
	}

	/**
	 * Serializes the coalesced stream and its component data for transport from a worker.
	 *
	 * @param resolver - Component registry providing the packet's IDs and schemas.
	 * @param reusePayloadPages - Whether the codec may reuse shared payload pages.
	 * @returns The command header and all backing payload buffers.
	 */
	public encode(resolver: ComponentResolver, reusePayloadPages = false): SharedArrayBuffer[] {
		this.#assertWritable();
		this.#collectDiffs(resolver, true);
		let count = this.#spawned.length;
		for (let i = 0; i < this.#diffCount; i++) {
			const diff = this.#diffPool[i];
			count += diff.destroy ? 1 : (diff.attach?.size ?? 0) + (diff.detach?.size ?? 0);
		}

		let spawnOffset = COMMAND_HEADER_BYTES + count * COMMAND_STRIDE_BYTES;
		let size = spawnOffset;
		for (const spawn of this.#spawned) {
			if (typeof spawn !== 'bigint') {
				size += spawn.packetBytes;
			}
		}

		const pairs = this.#workerPairs?.size ? this.#workerPairs : undefined;
		let pairOffset = size;
		size += (pairs?.size ?? 0) * COMPONENT_BYTES;
		assert(size <= MAX_COMMAND_BYTES, 'Command packet is too large');
		const buffer = new SharedArrayBuffer(size);
		const view = new DataView(buffer);
		const bytes = new Uint8Array(buffer);
		const payloads = this.#payloads.createWriter(reusePayloadPages);

		view.setInt32(0, count, LITTLE_ENDIAN);
		view.setInt32(4, COMMAND_STRIDE_BYTES, LITTLE_ENDIAN);

		if (pairs) {
			for (const entry of pairs.values()) {
				entry.offset = pairOffset;
				encodeComponent(view, pairOffset, entry.pair, resolver);
				pairOffset += COMPONENT_BYTES;
			}
		}

		let offset = COMMAND_HEADER_BYTES;
		const write = (type: CommandType, entity: EntityId, componentId = 0n, data?: ComponentWriteData<any>) => {
			let address = NO_PAYLOAD;
			const entry = pairs?.get(componentId);

			if (type === CommandType.Attach && data !== undefined) {
				const component = entry?.pair ?? resolver.getComponentById(componentId);
				if (component) {
					const layout = this.#payloads.layout(component);
					if (layout) {
						address = payloads.write(layout, data);
					}
				}
			}

			view.setInt32(offset + COMMAND_TYPE_OFFSET, type, LITTLE_ENDIAN);
			view.setInt32(offset + COMMAND_PAYLOAD_OFFSET, address, LITTLE_ENDIAN);
			view.setBigInt64(offset + COMMAND_ENTITY_OFFSET, entity, LITTLE_ENDIAN);
			// A negative component slot points to the full pair descriptor in the packet tail.
			view.setBigInt64(offset + COMMAND_COMPONENT_OFFSET, entry ? -BigInt(entry.offset) : componentId, LITTLE_ENDIAN);
			offset += COMMAND_STRIDE_BYTES;
		};

		for (const entity of this.#spawned) {
			if (typeof entity === 'bigint') {
				write(CommandType.Spawn, entity);
				continue;
			}

			assert(entity.count <= MAX_SPAWN_COUNT, 'Spawn count exceeds the worker packet limit');
			view.setInt32(offset + COMMAND_TYPE_OFFSET, CommandType.SpawnBatch, LITTLE_ENDIAN);
			view.setInt32(offset + COMMAND_PAYLOAD_OFFSET, spawnOffset, LITTLE_ENDIAN);
			view.setBigInt64(offset + COMMAND_ENTITY_OFFSET, entity.first, LITTLE_ENDIAN);
			view.setUint32(offset + COMMAND_COMPONENT_OFFSET, entity.count, LITTLE_ENDIAN);
			view.setUint32(offset + SPAWN_COMPONENT_COUNT_OFFSET, entity.shape.components.length, LITTLE_ENDIAN);
			entity.encode(view, bytes, spawnOffset, resolver);
			spawnOffset += entity.packetBytes;
			offset += COMMAND_STRIDE_BYTES;
		}

		for (const [entity, { attach, detach, destroy }] of this.#diffs) {
			if (destroy) {
				write(CommandType.Destroy, entity);
				continue;
			}

			if (detach) {
				for (let i = 0; i < detach.size; i++) {
					write(CommandType.Detach, entity, detach.ids[i]);
				}
			}

			if (attach) {
				for (let i = 0; i < attach.size; i++) {
					write(CommandType.Attach, entity, attach.ids[i], attach.data?.[i]);
				}
			}
		}

		const packet = [buffer];
		payloads.appendBuffers(packet);

		return packet;
	}

	/**
	 * Decodes worker commands, rebasing temporary IDs into this buffer's range.
	 *
	 * @throws If the packet layout or its component references are invalid.
	 * @param buffers - Packet header and payload pages from one worker.
	 * @param resolver - Registry used to resolve component descriptors for payload decoding.
	 */
	public ingest(buffers: readonly SharedArrayBuffer[], resolver: ComponentResolver): void {
		this.#assertWritable();
		assert(buffers.length > 0, 'Command buffers must include at least one buffer');

		const view = new DataView(buffers[0]);
		const count = view.getInt32(0, LITTLE_ENDIAN);
		const stride = view.getInt32(4, LITTLE_ENDIAN);
		assert(count >= 0 && stride === COMMAND_STRIDE_BYTES, 'Invalid command buffer header');

		const expected = COMMAND_HEADER_BYTES + count * COMMAND_STRIDE_BYTES;
		assert(view.byteLength >= expected, 'Command buffer size does not match command count');

		if (count === 0) {
			return;
		}

		const payloadPages: (DataView | undefined)[] = new Array(buffers.length);
		for (let i = 1; i < buffers.length; i++) {
			payloadPages[i] = new DataView(buffers[i]);
		}

		const length = this.length;
		const spawnCount = this.#spawnCount;
		const nextTempId = this.#nextTempId;
		// Rebase the worker's entire range, including IDs referenced by later edits.
		const tempOffset = nextTempId + 1n;
		let lastBatchEnd = 0n;
		try {
			for (let i = 0; i < count; i++) {
				const offset = COMMAND_HEADER_BYTES + i * stride;
				const type = view.getInt32(offset + COMMAND_TYPE_OFFSET, LITTLE_ENDIAN) as CommandType;
				const sourceId = view.getBigInt64(offset + COMMAND_ENTITY_OFFSET, LITTLE_ENDIAN);
				const entityId = sourceId < 0n ? sourceId + tempOffset : sourceId;
				if (entityId <= this.#nextTempId) {
					this.#nextTempId = entityId - 1n;
				}

				if (type === CommandType.SpawnBatch) {
					const dataOffset = view.getInt32(offset + COMMAND_PAYLOAD_OFFSET, LITTLE_ENDIAN);
					const count = view.getUint32(offset + COMMAND_COMPONENT_OFFSET, LITTLE_ENDIAN);
					const componentCount = view.getUint32(offset + SPAWN_COMPONENT_COUNT_OFFSET, LITTLE_ENDIAN);
					assert(dataOffset >= expected && count > 0 && sourceId < lastBatchEnd, 'Invalid worker spawn batch');
					lastBatchEnd = sourceId - BigInt(count - 1);

					const batch = this.#acquireSpawnBatch();
					batch.first = entityId;
					batch.decode(view, dataOffset, count, componentCount, resolver);
					this.#recordSpawnBatch(batch);
					const next = entityId - BigInt(count);
					if (next < this.#nextTempId) {
						this.#nextTempId = next;
					}

					continue;
				}

				if (type === CommandType.Spawn) {
					this.recordSpawn(entityId);
					continue;
				}

				if (type === CommandType.Destroy) {
					this.destroy(entityId);
					continue;
				}

				assert(type === CommandType.Attach || type === CommandType.Detach, 'Invalid worker command type');

				const componentId = view.getBigInt64(offset + COMMAND_COMPONENT_OFFSET, LITTLE_ENDIAN);
				let component: Component | null;
				if (componentId < 0n) {
					const start = Number(-componentId);
					assert(start >= expected && start + COMPONENT_BYTES <= view.byteLength, 'Invalid worker pair offset');
					component = decodeComponent(view, start, resolver);
					// Validate the packet now, but retain the target generation until commit.
					resolver.resolveComponentId(component);
				} else {
					component = resolver.getComponentById(componentId);
				}
				assert(component, 'Command component id is not registered');
				const reference = componentId < 0n ? component : componentId;

				if (type === CommandType.Detach) {
					this.detach(entityId, reference);
					continue;
				}

				const address = view.getInt32(offset + COMMAND_PAYLOAD_OFFSET, LITTLE_ENDIAN);
				if (address === NO_PAYLOAD) {
					this.attach(entityId, reference);
					continue;
				}

				const layout = this.#payloads.layout(component);
				assert(layout, 'Worker command payload requires a data component');

				this.attach(entityId, reference, this.#payloads.read(layout, payloadPages, address));
			}
		} catch (error) {
			this.#types.length = length;
			this.#entities.length = length;
			this.#components.length = length;
			this.#data.length = length;
			this.#nextTempId = nextTempId;
			this.#releaseSpawnBatches(spawnCount);

			throw error;
		}
	}

	/**
	 * Releases the stream's recorded data, reusable batches, and payload codec.
	 */
	public dispose(): void {
		this.clear();
		this.#diffPool.length = 0;
		this.#spawnPool.length = 0;
		this.#payloads.dispose();
	}

	/**
	 * @private
	 *
	 * Asserts that no initializer or commit currently owns the stream.
	 *
	 * @throws If the stream is locked by an active operation.
	 */
	#assertWritable(): void {
		assert(!this.#locked, 'Cannot change the command buffer while initializing a spawn or applying commands');
	}

	/**
	 * @private
	 *
	 * Reserves the next reusable batch slot.
	 *
	 * @returns An existing cleared batch or a new batch.
	 */
	#acquireSpawnBatch(): SpawnBatch {
		const index = this.#spawnCount++;
		return this.#spawnPool[index] ??= new SpawnBatch();
	}

	/**
	 * @private
	 *
	 * Records a staged batch and the first ID of its temporary range.
	 *
	 * @param batch - Initialized batch to include in the stream.
	 */
	#recordSpawnBatch(batch: SpawnBatch): void {
		this.#types.push(CommandType.SpawnBatch);
		this.#entities.push(batch.first);
		this.#components.push(undefined);
		this.#data.push(batch);
	}

	/**
	 * @private
	 *
	 * Clears pooled batches from the given active index onward.
	 *
	 * @param start - First active batch slot to release.
	 */
	#releaseSpawnBatches(start: number): void {
		while (this.#spawnCount > start) {
			this.#spawnPool[--this.#spawnCount].clear();
		}
	}

	/**
	 * @private
	 *
	 * Coalesces recorded operations into spawn batches and one ordered diff per entity.
	 *
	 * @param resolver - Registry that normalizes component descriptors to world-local IDs.
	 * @param encodePairs - Preserve full worker pair descriptors for transport to the main registry.
	 */
	#collectDiffs(resolver: ComponentResolver, encodePairs = false): void {
		this.#resetDiffs();
		const types = this.#types;
		const entities = this.#entities;
		const components = this.#components;
		const data = this.#data;
		const diffs = this.#diffs;
		const pool = this.#diffPool;
		let lastEntity: EntityId | undefined;
		let diff: EntityDiff | undefined;

		for (let i = 0; i < types.length; i++) {
			const type = types[i];
			const entity = entities[i];
			if (type === CommandType.Spawn) {
				this.#spawned.push(entity);
				continue;
			}

			if (type === CommandType.SpawnBatch) {
				this.#spawned.push(data[i] as SpawnBatch);
				continue;
			}

			if (entity !== lastEntity || !diff) {
				lastEntity = entity;
				diff = diffs.get(entity);
				if (!diff) {
					const index = this.#diffCount++;
					diff = (pool[index] ??= { destroy: false });
					diffs.set(entity, diff);
				}
			}

			if (type === CommandType.Destroy) {
				diff.destroy = true;
				continue;
			}

			const component = components[i];
			if (!component) {
				continue;
			}

			let id: ComponentId;
			if (encodePairs && typeof component !== 'bigint' && isPairComponent(component)) {
				const relation = resolver.resolveComponentId(component.relation);
				const target = resolver.resolveComponentId(component.target);
				id = createPair(relation, target);
				const pairs = this.#workerPairs ??= new Map();
				const existing = pairs.get(id);
				if (existing) {
					assert(
						existing.pair.target === component.target || resolver.resolveComponentId(existing.pair.target) === target,
						'Conflicting generations for the same worker pair target'
					);
				} else {
					pairs.set(id, { pair: component, offset: 0 });
				}
			} else {
				id = resolver.resolveComponentId(component);
			}

			if (diff.destroy) {
				continue;
			}

			if (type === CommandType.Attach) {
				diff.detach?.delete(id);
				(diff.attach ??= new ComponentEditList()).set(id, data[i] as ComponentWriteData<any> | undefined);
			} else {
				diff.attach?.delete(id);
				(diff.detach ??= new ComponentEditList()).set(id);
			}
		}

		for (let i = 0; i < this.#diffCount; i++) {
			const edit = pool[i];
			edit.attach?.prepare();
			edit.detach?.prepare();
		}
	}

	/**
	 * @private
	 *
	 * Clears the prior coalesced result while retaining reusable edit lists.
	 */
	#resetDiffs(): void {
		for (let i = 0; i < this.#diffCount; i++) {
			const diff = this.#diffPool[i];
			diff.attach?.reset();
			diff.detach?.reset();
			diff.destroy = false;
		}

		this.#diffCount = 0;
		this.#diffs.clear();
		this.#workerPairs?.clear();
		this.#spawned.length = 0;
	}
}
