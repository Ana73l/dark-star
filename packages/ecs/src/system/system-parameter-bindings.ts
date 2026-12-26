import { assert } from '@dark-star/misc';
import { calculatePadding } from '@dark-star/schema';

import { AccessType, isAccess } from '../access';
import type { ResourceLifecycle } from '../resource';

import { SystemLocalParameter } from './system-local';
import { SystemStateParameter } from './system-state';
import type { System } from './system';

/**
 * @internal
 *
 * Per-executor storage for system-specific parameters. The main world allocates
 * one aligned buffer for all SystemState slots and publishes it during worker
 * initialization. Local values are created independently when each executor
 * binds its systems.
 */
export class SystemParameterBindings implements Disposable {
	/**
	 * Allocates and initializes the authoritative system-state storage.
	 *
	 * @param systems - Systems in shared registration order.
	 * @param shared - Whether the backing memory is shared with ECS workers.
	 * @returns The bindings owned by the main world.
	 */
	public static allocate(systems: readonly Pick<System, 'params'>[], shared: boolean): SystemParameterBindings {
		return new SystemParameterBindings(systems, shared);
	}

	/**
	 * Attaches the worker to the authoritative system-state storage.
	 *
	 * @param systems - Systems reconstructed in bootstrap registration order.
	 * @param buffer - Shared state buffer published by main, when states exist.
	 * @returns The worker-local bindings.
	 */
	public static attach(systems: readonly System[], buffer?: ArrayBufferLike): SystemParameterBindings {
		return new SystemParameterBindings(systems, buffer);
	}

	/** Byte offsets indexed by system registration ID and parameter slot. */
	readonly #offsets: number[][] = [];
	/** Authoritative backing storage for schema-defined state. */
	#buffer?: ArrayBufferLike;
	/** Disposal callbacks for locally created values, in creation order. */
	#disposers?: Map<object, () => void>;
	/** Whether the executor has released these bindings. */
	#disposed = false;

	/**
	 * Computes matching state layouts and allocates or attaches their storage.
	 *
	 * @param systems - Systems in their shared registration order.
	 * @param storage - Boolean allocation mode on main or published buffer on a worker.
	 */
	constructor(systems: readonly Pick<System, 'params'>[], storage: boolean | ArrayBufferLike | undefined) {
		const states: { descriptor: SystemStateParameter<any>; offset: number }[] = [];
		let length = 0;
		for (let systemId = 0; systemId < systems.length; systemId++) {
			const params = systems[systemId].params;
			for (let index = 0; index < params.length; index++) {
				const param = params[index];
				const target = isAccess(param) ? param.target : param;
				if (target instanceof SystemStateParameter) {
					length += calculatePadding(length, target.alignment);
					const offsets = this.#offsets[systemId] ??= [];
					offsets[index] = length;
					states.push({ descriptor: target, offset: length });
					length += target.bytes;
				}
			}
		}

		if (!states.length) {
			assert(typeof storage === 'boolean' || storage === undefined, 'Unexpected system state buffer');
			return;
		}

		if (typeof storage === 'boolean') {
			const buffer = storage ? new SharedArrayBuffer(length) : new ArrayBuffer(length);
			this.#buffer = buffer;
			for (const { descriptor, offset } of states) {
				descriptor.initialize(buffer, offset);
			}
		} else {
			assert(
				typeof SharedArrayBuffer === 'function' && storage instanceof SharedArrayBuffer &&
				storage.byteLength === length,
				'Missing or incompatible shared system state buffer'
			);
			this.#buffer = storage;
		}
	}

	/** Backing buffer to publish during worker initialization, when state exists. */
	public get buffer(): ArrayBufferLike | undefined {
		return this.#buffer;
	}

	/**
	 * Binds a system-owned parameter slot on this executor.
	 *
	 * @param parameter - State or local descriptor.
	 * @param systemId - System registration index.
	 * @param index - Parameter slot within the system.
	 * @param access - Declared access to the parameter.
	 * @returns Local value or view over the assigned system-state region.
	 */
	public resolve(
		parameter: SystemLocalParameter<unknown> | SystemStateParameter<any>,
		systemId: number,
		index: number,
		access: AccessType
	): unknown {
		assert(!this.#disposed, 'System parameter bindings have been disposed');
		if (parameter instanceof SystemLocalParameter) {
			const value = parameter.create();
			if (value !== null && (typeof value === 'object' || typeof value === 'function')) {
				const instance = value as ResourceLifecycle & Partial<Disposable>;
				const dispose = typeof instance.dispose === 'function' ? instance.dispose : instance[Symbol.dispose];
				if (typeof dispose === 'function') {
					const disposers = this.#disposers ??= new Map();
					if (!disposers.has(instance)) {
						disposers.set(instance, dispose.bind(instance));
					}
				}
			}
			return value;
		}

		const offset = this.#offsets[systemId]?.[index];
		assert(this.#buffer && offset !== undefined, 'System state binding does not exist');
		return parameter.createView(this.#buffer, offset, access === AccessType.Read);
	}

	/**
	 * Disposes local values in reverse creation order and releases the state buffer.
	 *
	 * @throws An AggregateError when local disposal hooks fail.
	 */
	public dispose(): void {
		if (this.#disposed) {
			return;
		}
		this.#disposed = true;
		this.#buffer = undefined;
		this.#offsets.length = 0;
		const disposers = Array.from(this.#disposers?.values() ?? []);
		this.#disposers?.clear();
		const errors: unknown[] = [];
		for (let i = disposers.length - 1; i >= 0; i--) {
			try {
				disposers[i]();
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length) {
			throw new AggregateError(errors, 'System local disposal failed');
		}
	}

	/** Disposes the bindings through the disposable protocol. */
	public [Symbol.dispose](): void {
		this.dispose();
	}
}
