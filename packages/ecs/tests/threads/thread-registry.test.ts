import { describe, expect, it, vi } from 'vitest';

vi.mock('@dark-star/threads', () => {
	class ThreadHandle {
		public readonly source: any;
		public readonly options: any;
		public disposed = false;

		constructor(source: any, options: any = {}) {
			this.source = source;
			this.options = options;
		}

		dispose(): void {
			this.disposed = true;
		}
	}

	const createThreadPool = (_source: any, _options: any, opts: { threadCount: number }) => {
		return {
			threads: opts.threadCount,
			dispose: vi.fn()
		};
	};

	return { ThreadHandle, createThreadPool };
});

import { thread } from '../../src/threads/thread';
import { EcsThread } from '../../src/threads/ecs-thread';
import { DedicatedThreadRegistry, ThreadRegistry } from '../../src/threads/thread-registry';


describe('ThreadRegistry', () => {
	it('registers and resolves dedicated threads', () => {
		const registry = new DedicatedThreadRegistry();
		const t = thread('worker.js');

		const handle = registry.register(t);
		const fetched = registry.get(t);
		expect(fetched).toBe(handle);
		expect(() => registry.get(thread('other.js'))).toThrowError();

		registry.dispose();
		expect(handle.disposed).toBe(true);
		registry.dispose();
	});

	it('creates ecs pools based on thread count', () => {
		const single = new ThreadRegistry({ threadCount: 1 });
		expect(single.ecs).toBeNull();
		single.dispose();

		const multi = new ThreadRegistry({ threadCount: 3 });
		expect(multi.ecs).not.toBeNull();
		expect(multi.ecsCount).toBe(3);
		multi.dispose();
	});

	it('resolves ecs worker source in node', () => {
		const source = String(EcsThread.source);
		expect(source.includes('ecs-worker.js')).toBe(true);
	});
});
