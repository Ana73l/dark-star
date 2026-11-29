import { describe, expect, it } from 'vitest';
import { Worker } from 'node:worker_threads';

import { JobQueue, JobQueueControlIndex, JobQueueStateFlags } from '../../src/system/executors/parallel/job-queue';

const createWorker = (code: string, data: Record<string, unknown>): Promise<void> =>
	new Promise((resolve, reject) => {
		const worker = new Worker(code, { eval: true, workerData: data });
		worker.on('message', () => resolve());
		worker.on('error', reject);
		worker.on('exit', (code) => {
			if (code !== 0) {
				reject(new Error(`Worker exited with code ${code}`));
			}
		});
	});

describe('JobQueue', () => {
	it('claims jobs once across workers', async () => {
		if (typeof SharedArrayBuffer !== 'function') {
			return;
		}

		const jobCount = 128;
		const workerCount = 4;
		const control = new Int32Array(new SharedArrayBuffer(5 * Int32Array.BYTES_PER_ELEMENT));
		const claims = new Int32Array(new SharedArrayBuffer(jobCount * Int32Array.BYTES_PER_ELEMENT));
		const counts = new Int32Array(new SharedArrayBuffer(jobCount * Int32Array.BYTES_PER_ELEMENT));

		Atomics.store(control, JobQueueControlIndex.JobHead, 0);
		Atomics.store(control, JobQueueControlIndex.JobCount, jobCount);
		Atomics.store(control, JobQueueControlIndex.DoneCount, 0);
		Atomics.store(control, JobQueueControlIndex.StateFlags, 0);

		const workerCode = `
const { workerData, parentPort } = require('node:worker_threads');
const control = new Int32Array(workerData.control);
const claims = new Int32Array(workerData.claims);
const counts = new Int32Array(workerData.counts);
const jobCount = workerData.jobCount;
const headIndex = workerData.headIndex;
const doneIndex = workerData.doneIndex;
const workerId = workerData.workerId;

while (true) {
	const index = Atomics.add(control, headIndex, 1);
	if (index >= jobCount) {
		break;
	}
	claims[index] = workerId;
	Atomics.add(counts, index, 1);
}

Atomics.add(control, doneIndex, 1);
parentPort.postMessage('done');
`;

		const workers: Promise<void>[] = [];
		for (let i = 0; i < workerCount; i++) {
			workers.push(
				createWorker(workerCode, {
					control: control.buffer,
					claims: claims.buffer,
					counts: counts.buffer,
					jobCount,
					headIndex: JobQueueControlIndex.JobHead,
					doneIndex: JobQueueControlIndex.DoneCount,
					workerId: i + 1
				})
			);
		}

		await Promise.all(workers);

		expect(Atomics.load(control, JobQueueControlIndex.DoneCount)).toBe(workerCount);

		for (let i = 0; i < jobCount; i++) {
			expect(claims[i]).toBeGreaterThan(0);
			expect(Atomics.load(counts, i)).toBe(1);
		}
	});

	it('publishes epochs and resets control state', () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		const queue = new JobQueue(2);
		Atomics.store(queue.control, JobQueueControlIndex.Epoch, 2);
		Atomics.store(queue.control, JobQueueControlIndex.JobHead, 5);
		Atomics.store(queue.control, JobQueueControlIndex.DoneCount, 7);
		Atomics.store(queue.control, JobQueueControlIndex.StateFlags, JobQueueStateFlags.Abort);

		const epoch = queue.publish(3);
		expect(epoch).toBe(Atomics.load(queue.control, JobQueueControlIndex.Epoch));
		expect(Atomics.load(queue.control, JobQueueControlIndex.JobCount)).toBe(3);
		expect(Atomics.load(queue.control, JobQueueControlIndex.JobHead)).toBe(0);
		expect(Atomics.load(queue.control, JobQueueControlIndex.DoneCount)).toBe(0);
		expect(Atomics.load(queue.control, JobQueueControlIndex.StateFlags)).toBe(0);
	});

	it('aborts by setting the abort flag', () => {
		if (typeof SharedArrayBuffer !== 'function' || typeof Atomics === 'undefined') {
			return;
		}

		const queue = new JobQueue(1);
		queue.abort();
		expect(Atomics.load(queue.control, JobQueueControlIndex.StateFlags)).toBe(JobQueueStateFlags.Abort);
	});

	it('ensures capacity and preserves queued data', () => {
		if (typeof SharedArrayBuffer !== 'function') {
			return;
		}

		const queue = new JobQueue(1);
		queue.systemIds[0] = 9;
		queue.tableIds[0] = 3;
		queue.pageIds[0] = 4;
		queue.jobEnds[0] = 1;

		queue.ensureCapacity(4);

		expect(queue.capacity).toBeGreaterThanOrEqual(4);
		expect(queue.systemIds[0]).toBe(9);
		expect(queue.tableIds[0]).toBe(3);
		expect(queue.pageIds[0]).toBe(4);
		expect(queue.jobEnds[0]).toBe(1);
		expect(queue.view.systemIds).toBe(queue.systemIds);
		expect(queue.view.jobEnds).toBe(queue.jobEnds);
	});
});
