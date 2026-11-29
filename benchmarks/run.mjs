import { buildMatrix } from './matrix.mjs';
import { prepareWorkload } from './workloads.mjs';

const memory = () => {
	const usage = globalThis.Deno?.memoryUsage() ?? globalThis.process?.memoryUsage();
	if (usage) {
		return {
			rssBytes: usage.rss,
			heapUsedBytes: usage.heapUsed,
			arrayBufferBytes: usage.arrayBuffers ?? null
		};
	}
	return { rssBytes: null, heapUsedBytes: performance.memory?.usedJSHeapSize ?? null, arrayBufferBytes: null };
};

export const measure = async (workload, { warmup, samples }) => {
	const timings = workload.phases.map(() => []);
	let dispatchesBeforeSamples;
	for (let round = 0; round < warmup + samples; round++) {
		if (round === warmup) {
			dispatchesBeforeSamples = workload.dispatches();
		}
		for (let index = 0; index < workload.phases.length; index++) {
			const phase = workload.phases[index];
			const start = performance.now();
			const pending = phase.run();
			if (pending) {
				await pending;
			}
			const elapsed = performance.now() - start;
			if (round >= warmup) {
				timings[index].push(elapsed);
			}
		}
	}
	const dispatches = workload.dispatches();
	for (const key of Object.keys(dispatches)) {
		dispatches[key] -= dispatchesBeforeSamples[key];
	}
	return { timings, dispatches };
};

export const verify = async (workload, iterations) => {
	for (const phase of workload.phases) {
		if (workload.phases.length > 1) {
			await phase.run();
		}
		phase.verify(iterations);
	}
	workload.verifyVelocities?.();
};

export const summarize = (phase, samplesMs) => {
	const sorted = [...samplesMs].sort((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);
	const p50Ms = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
	const totalMs = samplesMs.reduce((sum, value) => sum + value, 0);
	return {
		operation: phase.operation,
		unitsPerSample: phase.units,
		p50Ms,
		p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
		p99Ms: sorted[Math.ceil(sorted.length * 0.99) - 1],
		minMs: sorted[0],
		maxMs: sorted.at(-1),
		unitsPerSecond: totalMs > 0 ? (phase.units * samplesMs.length * 1_000) / totalMs : null,
		samplesMs
	};
};

export const runBenchmarks = async (options, environment, report) => {
	const cases = buildMatrix(options);
	if (cases.length === 0) {
		throw new Error('The filters selected zero benchmark cases');
	}
	await report({ kind: 'configuration', environment, options, cases: cases.length });
	const singleThreadMedians = new Map();
	const spatialResults = new Map();

	for (const [index, spec] of cases.entries()) {
		const memoryBefore = memory();
		let workload;
		try {
			workload = await prepareWorkload(spec);
			const memoryPopulated = memory();
			const { timings, dispatches } = await measure(workload, options);
			const memoryAfter = memory();
			const storage = workload.storage();
			await verify(workload, options.warmup + options.samples);
			const result = {
				kind: 'result',
				environment,
				caseIndex: index + 1,
				...spec,
				buildMs: workload.buildMs,
				populateMs: workload.populateMs,
				initialSyncMs: workload.initialSyncMs,
				changedEntities: workload.changedEntities,
				storage,
				dispatches,
				details: workload.details?.(),
				memoryBefore,
				memoryPopulated,
				memoryAfter
			};
			if (spec.scenario === 'octree-ecs' || spec.scenario === 'octree-pack' || spec.scenario === 'grid-pairs') {
				const key = JSON.stringify([spec.entityCount, spec.archetypeCount, spec.layout, spec.payload, spec.awakePercent]);
				const { checksum, contacts, visible, relocations, candidates, overlaps, actualPairs, activity, awake } = result.details;
				const outcome = JSON.stringify([checksum, contacts, visible]);
				if (spatialResults.has(key) && spatialResults.get(key) !== outcome) {
					throw new Error('Spatial indexes or execution modes produced different outcomes');
				}
				spatialResults.set(key, outcome);
				const countKey = JSON.stringify([key, spec.scenario === 'grid-pairs']);
				const counts = JSON.stringify([relocations, candidates, overlaps, actualPairs, awake,
					activity?.map(([active, woke, slept]) => [active, woke, slept])]);
				if (spatialResults.has(countKey) && spatialResults.get(countKey) !== counts) {
					throw new Error('Spatial execution modes counted different work');
				}
				spatialResults.set(countKey, counts);
			}
			for (const [phaseIndex, phase] of workload.phases.entries()) {
				const stats = summarize(phase, timings[phaseIndex]);
				const key = JSON.stringify([
					spec.scenario,
					spec.entityCount,
					spec.archetypeCount,
					spec.componentCount,
					spec.layout,
					spec.loop,
					spec.churnPercent,
					spec.payload,
					spec.awakePercent,
					phase.operation
				]);
				if (spec.mode === 'single' || spec.mode === 'commands') {
					singleThreadMedians.set(key, stats.p50Ms);
				}
				const baseline = singleThreadMedians.get(key);
				const speedup = spec.workers > 0 && baseline > 0 && stats.p50Ms > 0 ? baseline / stats.p50Ms : null;
				await report({ ...result, ...stats, speedup });
			}
		} catch (error) {
			throw new Error(`Benchmark case ${index + 1} failed ${JSON.stringify(spec)}`, { cause: error });
		} finally {
			await workload?.dispose();
		}
	}
};
