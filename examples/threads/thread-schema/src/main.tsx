import { render } from 'solid-js/web';
import { createMemo, createSignal, onCleanup, onMount } from 'solid-js';

import { ThreadHandle } from '@dark-star/threads';

import { analyzeTelemetry, createTelemetryArrays } from './common';

const RunTarget = { Main: 0, Worker: 1 } as const;
type RunTarget = (typeof RunTarget)[keyof typeof RunTarget];

const StatusState = { Idle: 0, Working: 1, Complete: 2 } as const;
type StatusState = (typeof StatusState)[keyof typeof StatusState];

const runTargetLabels = {
	[RunTarget.Main]: 'main',
	[RunTarget.Worker]: 'worker'
};

type ResultState = {
	target: RunTarget | null;
	records: number;
	avgLatency: number;
	peakCpu: number;
	durationMs: number;
	maxGap: number;
};

const bytesPerRecord = 12;
const passes = 12;
const spinMs = 120;

const formatPercent = (value: number): string => `${value.toFixed(0)}%`;

const statusLabel = (state: StatusState): string => {
	if (state === StatusState.Working) {
		return 'Working...';
	}
	if (state === StatusState.Complete) {
		return 'Complete';
	}
	return 'Idle';
};

const statusClass = (state: StatusState): string => {
	if (state === StatusState.Working) {
		return 'status-pill status-working';
	}
	if (state === StatusState.Complete) {
		return 'status-pill status-complete';
	}
	return 'status-pill status-idle';
};

const severityClass = (value: number, goodThreshold: number, warnThreshold: number): string => {
	if (value >= warnThreshold) {
		return 'result-value bad';
	}
	if (value >= goodThreshold) {
		return 'result-value warn';
	}
	return 'result-value good';
};

const App = () => {
	const [count, setCount] = createSignal(20_000_000);
	const [tickerPos, setTickerPos] = createSignal(0);
	const [running, setRunning] = createSignal(false);
	const [mainStatus, setMainStatus] = createSignal<StatusState>(StatusState.Idle);
	const [workerStatus, setWorkerStatus] = createSignal<StatusState>(StatusState.Idle);
	const [latest, setLatest] = createSignal<ResultState>({
		target: null,
		records: count(),
		avgLatency: 0,
		peakCpu: 0,
		durationMs: 0,
		maxGap: 0
	});

	const thread = new ThreadHandle<typeof import('./worker').default>(
		new URL('./worker.ts', import.meta.url),
		{ type: 'module' }
	);
	let arrays: ReturnType<typeof createTelemetryArrays> | null = null;
	let arraysCount = 0;
	let tickerDir = 1;
	let lastFrame = performance.now();
	const runMetrics = {
		active: false,
		pendingFinalize: false,
		maxDelta: 0,
		target: null as RunTarget | null,
		durationMs: 0,
		avgLatency: 0,
		peakCpu: 0,
		records: 0
	};

	const recordSizeLabel = createMemo(() => {
		const mb = (count() * bytesPerRecord) / (1024 * 1024);
		return `~${mb.toFixed(1)} MB`;
	});

	const latencyPercent = createMemo(() => Math.min(100, (latest().avgLatency / 60) * 100));
	const cpuPercent = createMemo(() => Math.min(100, latest().peakCpu * 100));
	const latencyPercentLabel = createMemo(() => formatPercent(latencyPercent()));
	const cpuPercentLabel = createMemo(() => formatPercent(cpuPercent()));
	const latencyWidth = createMemo(() => `${latencyPercent()}%`);
	const cpuWidth = createMemo(() => `${cpuPercent()}%`);
	const tickerStyle = createMemo(() => ({ left: `${tickerPos()}%` }));
	const mainStatusLabel = createMemo(() => statusLabel(mainStatus()));
	const workerStatusLabel = createMemo(() => statusLabel(workerStatus()));
	const mainStatusClass = createMemo(() => statusClass(mainStatus()));
	const workerStatusClass = createMemo(() => statusClass(workerStatus()));
	const latestTarget = createMemo(() => {
		const { target } = latest();
		return target === null ? '-' : runTargetLabels[target];
	});
	const latestRecords = createMemo(() => latest().records.toLocaleString());
	const latestLatencyValue = createMemo(() => latest().avgLatency);
	const latestCpuValue = createMemo(() => latest().peakCpu);
	const latestDurationValue = createMemo(() => latest().durationMs);
	const latestGapValue = createMemo(() => latest().maxGap);
	const latestLatencyLabel = createMemo(() =>
		latestLatencyValue() ? `${latestLatencyValue().toFixed(2)}ms` : '-');
	const latestCpuLabel = createMemo(() =>
		latestCpuValue() ? `${(latestCpuValue() * 100).toFixed(1)}%` : '-');
	const latestDurationLabel = createMemo(() =>
		latestDurationValue() ? `${latestDurationValue().toFixed(1)}ms` : '-');
	const latestGapLabel = createMemo(() =>
		latestGapValue() ? `${latestGapValue().toFixed(1)}ms` : '-');
	const latestLatencyClass = createMemo(() => severityClass(latestLatencyValue(), 24, 40));
	const latestCpuClass = createMemo(() => severityClass(latestCpuValue() * 100, 60, 85));
	const latestDurationClass = createMemo(() => severityClass(latestDurationValue(), 200, 400));
	const latestGapClass = createMemo(() => severityClass(latestGapValue(), 20, 50));

	const ensureArrays = (): ReturnType<typeof createTelemetryArrays> => {
		if (arrays && arraysCount === count()) {
			return arrays;
		}
		arrays = createTelemetryArrays(count());
		arraysCount = count();
		return arrays;
	};

	const beginRun = (target: RunTarget): void => {
		runMetrics.active = true;
		runMetrics.pendingFinalize = false;
		runMetrics.maxDelta = 0;
		runMetrics.target = target;
		runMetrics.durationMs = 0;
		runMetrics.avgLatency = 0;
		runMetrics.peakCpu = 0;
		runMetrics.records = count();
		setRunning(true);
		if (target === RunTarget.Main) {
			setMainStatus(StatusState.Working);
		} else {
			setWorkerStatus(StatusState.Working);
		}
	};

	const finalizeRun = (): void => {
		setLatest({
			target: runMetrics.target,
			records: runMetrics.records,
			avgLatency: runMetrics.avgLatency,
			peakCpu: runMetrics.peakCpu,
			durationMs: runMetrics.durationMs,
			maxGap: runMetrics.maxDelta
		});
		if (runMetrics.target === RunTarget.Main) {
			setMainStatus(StatusState.Complete);
		}
		if (runMetrics.target === RunTarget.Worker) {
			setWorkerStatus(StatusState.Complete);
		}
		setRunning(false);
		runMetrics.pendingFinalize = false;
		runMetrics.target = null;
	};

	const runMainThread = (): void => {
		if (running()) {
			return;
		}
		beginRun(RunTarget.Main);
		const arrays = ensureArrays();
		const start = performance.now();
		const result = analyzeTelemetry(arrays, count(), passes, spinMs);
		runMetrics.durationMs = performance.now() - start;
		runMetrics.avgLatency = result.avgLatency;
		runMetrics.peakCpu = result.peakCpu;
		runMetrics.active = false;
		runMetrics.pendingFinalize = true;
	};

	const runWorkerThread = async (): Promise<void> => {
		if (running()) {
			return;
		}
		beginRun(RunTarget.Worker);
		const arrays = ensureArrays();
		const start = performance.now();
		const result = await thread.api.analyze(
			arrays.id.buffer,
			arrays.latencyMs.buffer,
			arrays.cpuLoad.buffer,
			count(),
			passes,
			spinMs
		);
		runMetrics.durationMs = performance.now() - start;
		runMetrics.avgLatency = result.avgLatency;
		runMetrics.peakCpu = result.peakCpu;
		runMetrics.active = false;
		runMetrics.pendingFinalize = true;
	};

	onMount(() => {
		let rafId = 0;
		const tick = () => {
			const now = performance.now();
			const delta = now - lastFrame;
			lastFrame = now;
			let nextPos = tickerPos() + tickerDir * delta * 0.06;
			if (nextPos > 100) {
				nextPos = 100;
				tickerDir = -1;
			}
			if (nextPos < 0) {
				nextPos = 0;
				tickerDir = 1;
			}
			setTickerPos(nextPos);

			if (runMetrics.active || runMetrics.pendingFinalize) {
				runMetrics.maxDelta = Math.max(runMetrics.maxDelta, delta);
			}
			if (runMetrics.pendingFinalize) {
				finalizeRun();
			}
			rafId = requestAnimationFrame(tick);
		};
		rafId = requestAnimationFrame(tick);
		onCleanup(() => cancelAnimationFrame(rafId));
	});

	return (
		<div class="panel">
			<h1>Telemetry batch analysis</h1>
			<p class="subtitle">Scan latency and CPU samples and report summary statistics.</p>
			<div class="buttons">
				<button class="button" onClick={runMainThread} disabled={running}>
					Run on main thread
				</button>
				<button class="button secondary" onClick={runWorkerThread} disabled={running}>
					Run on worker thread
				</button>
			</div>
			<div class="controls">
				<label class="control-label" for="record-count">
					Records
				</label>
				<input
					id="record-count"
					type="number"
					min="100000"
					step="100000"
					value={count}
					onInput={(event) => {
						const next = Number(event.currentTarget.value.replace(/,/g, ''));
						if (Number.isFinite(next) && next > 0) {
							setCount(Math.floor(next));
						}
					}}
				/>
				<span class="control-hint">{recordSizeLabel}</span>
			</div>
			<div class="summary">
				Processing schema: <strong>id</strong>, <strong>latencyMs</strong>, <strong>cpuLoad</strong>.
				Computes average latency and peak CPU usage.
			</div>
			<div class="status-grid">
				<div>
					Main thread status: <span class={mainStatusClass}>{mainStatusLabel}</span>
				</div>
				<div>
					Worker thread status: <span class={workerStatusClass}>{workerStatusLabel}</span>
				</div>
				<div class="ticker-track">
					<div class="ticker-dot" style={tickerStyle}></div>
				</div>
			</div>
			<div class="metrics">
				<div class="metric">
					<div>Avg latency</div>
					<div class="bar">
						<span style={() => ({ width: latencyWidth() })}>{latencyPercentLabel}</span>
					</div>
				</div>
				<div class="metric">
					<div>Peak CPU</div>
					<div class="bar">
						<span style={() => ({ width: cpuWidth() })}>{cpuPercentLabel}</span>
					</div>
				</div>
			</div>
			<div class="results">
				<div class="result-card">
					<div class="result-title">Latest analysis</div>
					<div class="result-row">
						<span>Run target</span>
						<span class="result-value">{latestTarget}</span>
					</div>
					<div class="result-row">
						<span>Records</span>
						<span class="result-value">{latestRecords}</span>
					</div>
					<div class="result-row">
						<span>Avg latency</span>
						<span class={latestLatencyClass}>{latestLatencyLabel}</span>
					</div>
					<div class="result-row">
						<span>Peak CPU</span>
						<span class={latestCpuClass}>{latestCpuLabel}</span>
					</div>
					<div class="result-row">
						<span>Duration</span>
						<span class={latestDurationClass}>{latestDurationLabel}</span>
					</div>
					<div class="result-row">
						<span>Max frame gap</span>
						<span class={latestGapClass}>{latestGapLabel}</span>
					</div>
				</div>
			</div>
		</div>
	);
};

const root = document.getElementById('app');
if (!root) {
	throw new Error('Missing #app container');
}

render(() => (<App /> as unknown as any), root);
