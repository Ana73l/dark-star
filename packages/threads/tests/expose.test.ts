import { describe, expect, it, vi } from 'vitest';

describe('expose', () => {
	it('responds to worker requests', async () => {
		vi.resetModules();

		vi.doMock('@dark-star/web-worker', () => ({
			ensureWorkerScope: () => globalThis,
			createWorker: () => ({
				postMessage: () => undefined,
				onMessage: () => undefined,
				onError: () => undefined,
				terminate: () => undefined
			})
		}));

		const responses: unknown[] = [];
		(globalThis as { postMessage?: (value: unknown) => void }).postMessage = (value: unknown): void => {
			responses.push(value);
		};
		(globalThis as { onmessage?: ((event: { data: unknown }) => void) | null }).onmessage = null;

		const { expose } = await import('@dark-star/threads');

		const api = expose({
			add(a: number, b: number) {
				return a + b;
			}
		});

		expect(typeof api.add).toBe('function');

		const onmessage = (globalThis as { onmessage?: (event: { data: unknown }) => void }).onmessage;
		onmessage?.({ data: { id: 1, method: 'add', args: [2, 3] } });

		await Promise.resolve();

		expect(responses).toEqual([{ id: 1, ok: true, value: 5 }]);
	});

	it('binds class methods to the API instance', async () => {
		vi.resetModules();

		vi.doMock('@dark-star/web-worker', () => ({
			ensureWorkerScope: () => globalThis,
			createWorker: () => ({
				postMessage: () => undefined,
				onMessage: () => undefined,
				onError: () => undefined,
				terminate: () => undefined
			})
		}));

		const responses: unknown[] = [];
		(globalThis as { postMessage?: (value: unknown) => void }).postMessage = (value: unknown): void => {
			responses.push(value);
		};
		(globalThis as { onmessage?: ((event: { data: unknown }) => void) | null }).onmessage = null;

		const { expose } = await import('@dark-star/threads');

		class Counter {
			#count = 0;

			inc(): number {
				this.#count += 1;
				return this.#count;
			}
		}

		expose(new Counter());

		const onmessage = (globalThis as { onmessage?: (event: { data: unknown }) => void }).onmessage;
		onmessage?.({ data: { id: 1, method: 'inc', args: [] } });
		onmessage?.({ data: { id: 2, method: 'inc', args: [] } });
		onmessage?.({ data: { id: 3, method: 'inc', args: [] } });

		await Promise.resolve();

		expect(responses).toEqual([
			{ id: 1, ok: true, value: 1 },
			{ id: 2, ok: true, value: 2 },
			{ id: 3, ok: true, value: 3 }
		]);
	});

	it('sends transfer lists when handlers return transfer results', async () => {
		vi.resetModules();

		vi.doMock('@dark-star/web-worker', () => ({
			ensureWorkerScope: () => globalThis,
			createWorker: () => ({
				postMessage: () => undefined,
				onMessage: () => undefined,
				onError: () => undefined,
				terminate: () => undefined
			})
		}));

		const responses: Array<{ value: unknown; transfer?: unknown[] }> = [];
		(globalThis as { postMessage?: (value: unknown, transfer?: unknown[]) => void }).postMessage = (
			value: unknown,
			transfer?: unknown[]
		): void => {
			responses.push({ value, transfer });
		};
		(globalThis as { onmessage?: ((event: { data: unknown }) => void) | null }).onmessage = null;

		const { expose, transfer } = await import('@dark-star/threads');

		expose({
			build() {
				const buffer = new ArrayBuffer(8);
				return transfer(buffer, [buffer]);
			}
		});

		const onmessage = (globalThis as { onmessage?: (event: { data: unknown }) => void }).onmessage;
		onmessage?.({ data: { id: 1, method: 'build', args: [] } });

		await Promise.resolve();

		expect(responses).toHaveLength(1);
		expect(responses[0].value).toEqual({ id: 1, ok: true, value: expect.any(ArrayBuffer) });
		expect(responses[0].transfer).toHaveLength(1);
	});

	it('does not invoke getters while collecting handlers', async () => {
		vi.resetModules();

		vi.doMock('@dark-star/web-worker', () => ({
			ensureWorkerScope: () => globalThis,
			createWorker: () => ({
				postMessage: () => undefined,
				onMessage: () => undefined,
				onError: () => undefined,
				terminate: () => undefined
			})
		}));

		(globalThis as { postMessage?: (value: unknown) => void }).postMessage = () => undefined;
		(globalThis as { onmessage?: ((event: { data: unknown }) => void) | null }).onmessage = null;

		const { expose } = await import('@dark-star/threads');

		class WithGetter {
			get trap(): number {
				throw new Error('getter executed');
			}

			ping(): string {
				return 'pong';
			}
		}

		expect(() => expose(new WithGetter())).not.toThrow();
	});
});
