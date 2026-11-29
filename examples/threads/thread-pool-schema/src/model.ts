import { createMemo, createSignal, onCleanup, onMount } from 'solid-js';

import { ThreadPool } from '@dark-star/threads';

import {
    layoutFor,
    createDataView,
    createProgressView,
    processRange,
    seedShipments,
    summarizeShipments,
    type BufferLayout,
    type ShipmentSummary,
    type WorkerInitPayload
} from './common';
import { formatFee, formatMs, formatNumber, severityClass, statusClass, statusLabel, StatusState } from './format';

const RunTarget = { Main: 0, Pool: 1 } as const;
type RunTarget = (typeof RunTarget)[keyof typeof RunTarget];

const runTargetLabels = {
	[RunTarget.Main]: 'main',
	[RunTarget.Pool]: 'pool'
};

type ResultState = {
    target: RunTarget | null;
    records: number;
    durationMs: number;
    maxGap: number;
    averageFee: number;
    averageScore: number;
    maxFee: number;
    highRiskCount: number;
};

type BufferState = {
    buffer: SharedArrayBuffer;
    layout: BufferLayout;
    dataView: DataView;
    progressView: Uint32Array;
    recordCount: number;
    chunkCount: number;
};

type RunMetrics = {
    active: boolean;
    pendingFinalize: boolean;
    maxDelta: number;
    target: RunTarget | null;
    durationMs: number;
    result: ShipmentSummary | null;
    records: number;
};

type ChunkRange = {
    start: number;
    end: number;
    index: number;
};

type RunActions = {
    runMainThread: () => void;
    runThreadPool: () => Promise<void>;
};

export type DemoModel = {
    recordCount: ReturnType<typeof createSignal<number>>[0];
    threadCount: ReturnType<typeof createSignal<number>>[0];
    running: ReturnType<typeof createSignal<boolean>>[0];
    errorMessage: ReturnType<typeof createSignal<string | null>>[0];
    hasSharedArrayBuffer: boolean;
    bufferSizeLabel: ReturnType<typeof createMemo<string>>;
    chunkCount: ReturnType<typeof createMemo<number>>;
    chunkSizeLabel: ReturnType<typeof createMemo<string>>;
    progressLabel: ReturnType<typeof createMemo<string>>;
    progressWidth: ReturnType<typeof createMemo<string>>;
    mainStatusClass: ReturnType<typeof createMemo<string>>;
    mainStatusLabel: ReturnType<typeof createMemo<string>>;
    poolStatusClass: ReturnType<typeof createMemo<string>>;
    poolStatusLabel: ReturnType<typeof createMemo<string>>;
    tickerStyle: ReturnType<typeof createMemo<{ left: string }>>;
    latestTarget: ReturnType<typeof createMemo<string>>;
    latestRecords: ReturnType<typeof createMemo<string>>;
    latestAvgFee: ReturnType<typeof createMemo<string>>;
    avgFeeClass: ReturnType<typeof createMemo<string>>;
    latestAvgScore: ReturnType<typeof createMemo<string>>;
    avgScoreClass: ReturnType<typeof createMemo<string>>;
    latestHighRisk: ReturnType<typeof createMemo<string>>;
    latestMaxFee: ReturnType<typeof createMemo<string>>;
    maxFeeClass: ReturnType<typeof createMemo<string>>;
    latestDuration: ReturnType<typeof createMemo<string>>;
    durationClass: ReturnType<typeof createMemo<string>>;
    latestGap: ReturnType<typeof createMemo<string>>;
    gapClass: ReturnType<typeof createMemo<string>>;
    setRecordCount: (value: number) => void;
    setThreadCount: (value: number) => void;
    actions: RunActions;
};

export const createDemoModel = (): DemoModel => {
    const [recordCount, setRecordCount] = createSignal(1_200_000);
    const [threadCount, setThreadCount] = createSignal(Math.max(1, (navigator.hardwareConcurrency ?? 6) - 1));
    const [running, setRunning] = createSignal(false);
	const [mainStatus, setMainStatus] = createSignal<StatusState>(StatusState.Idle);
	const [poolStatus, setPoolStatus] = createSignal<StatusState>(StatusState.Idle);
    const [progressPercent, setProgressPercent] = createSignal(0);
    const [tickerPos, setTickerPos] = createSignal(0);
    const [latest, setLatest] = createSignal<ResultState>({
        target: null,
        records: recordCount(),
        durationMs: 0,
        maxGap: 0,
        averageFee: 0,
        averageScore: 0,
        maxFee: 0,
        highRiskCount: 0
    });
    const [errorMessage, setErrorMessage] = createSignal<string | null>(null);
    const hasSharedArrayBuffer = typeof SharedArrayBuffer !== 'undefined';

    let bufferState: BufferState | null = null;
    let pool: ThreadPool<typeof import('./worker').default> | null = null;
    let tickerDir = 1;
    let lastFrame = performance.now();
    const runMetrics: RunMetrics = {
        active: false,
        pendingFinalize: false,
        maxDelta: 0,
        target: null,
        durationMs: 0,
        result: null,
        records: 0
    };

    const chunkCount = createMemo(() => {
        const threads = Math.max(1, threadCount());
        const chunks = Math.max(1, Math.min(recordCount(), threads * 4));
        return chunks;
    });

    const bufferSizeLabel = createMemo(() => {
        const layout = layoutFor(recordCount(), chunkCount());
        const mb = layout.totalBytes / (1024 * 1024);
        return `${mb.toFixed(1)} MB`;
    });

    const chunkSizeLabel = createMemo(() => {
        const size = Math.ceil(recordCount() / chunkCount());
        return `${formatNumber(size)} records`;
    });

    const progressLabel = createMemo(() => `${progressPercent().toFixed(0)}%`);
    const progressWidth = createMemo(() => `${progressPercent()}%`);
    const tickerStyle = createMemo(() => ({ left: `${tickerPos()}%` }));
    const mainStatusLabel = createMemo(() => statusLabel(mainStatus()));
    const poolStatusLabel = createMemo(() => statusLabel(poolStatus()));
    const mainStatusClass = createMemo(() => statusClass(mainStatus()));
    const poolStatusClass = createMemo(() => statusClass(poolStatus()));

	const latestTarget = createMemo(() => {
		const { target } = latest();
		return target === null ? '-' : runTargetLabels[target];
	});
    const latestRecords = createMemo(() => formatNumber(latest().records));
    const latestDuration = createMemo(() => (latest().durationMs ? formatMs(latest().durationMs) : '-'));
    const latestGap = createMemo(() => (latest().maxGap ? formatMs(latest().maxGap) : '-'));
    const latestAvgFee = createMemo(() => (latest().averageFee ? formatFee(latest().averageFee) : '-'));
    const latestAvgScore = createMemo(() => (latest().averageScore ? latest().averageScore.toFixed(2) : '-'));
    const latestMaxFee = createMemo(() => (latest().maxFee ? formatFee(latest().maxFee) : '-'));
    const latestHighRisk = createMemo(() => (latest().highRiskCount ? formatNumber(latest().highRiskCount) : '-'));

    const avgFeeClass = createMemo(() => severityClass(latest().averageFee, 1200, 2600));
    const avgScoreClass = createMemo(() => severityClass(latest().averageScore, 160, 320, false));
    const maxFeeClass = createMemo(() => severityClass(latest().maxFee, 4500, 7000));
    const gapClass = createMemo(() => severityClass(latest().maxGap, 18, 45));
    const durationClass = createMemo(() => severityClass(latest().durationMs, 200, 450));

    const ensurePool = (): ThreadPool<typeof import('./worker').default> => {
        const threads = Math.max(1, threadCount());
        if (pool && pool.threads === threads) {
            return pool;
        }

        if (pool) {
            pool.dispose();
        }

		pool = new ThreadPool<typeof import('./worker').default>(
			new URL('./worker.ts', import.meta.url),
			{ type: 'module' },
			{ threadCount: threads }
		);

        return pool;
    };

    const prepareBuffer = (): BufferState => {
        if (typeof SharedArrayBuffer === 'undefined') {
            throw new Error('SharedArrayBuffer is not available in this runtime.');
        }

        const count = recordCount();
        const chunks = chunkCount();

        if (bufferState && bufferState.recordCount === count && bufferState.chunkCount === chunks) {
            bufferState.progressView.fill(0);
            seedShipments(bufferState.dataView, count);
            return bufferState;
        }

        const layout = layoutFor(count, chunks);
        const buffer = new SharedArrayBuffer(layout.totalBytes);
        const dataView = createDataView(buffer, layout);
        const progressView = createProgressView(buffer, layout);

        progressView.fill(0);
        seedShipments(dataView, count);

        bufferState = {
            buffer,
            layout,
            dataView,
            progressView,
            recordCount: count,
            chunkCount: chunks
        };

        return bufferState;
    };

    const beginRun = (target: RunTarget): void => {
        runMetrics.active = true;
        runMetrics.pendingFinalize = false;
        runMetrics.maxDelta = 0;
        runMetrics.target = target;
        runMetrics.durationMs = 0;
        runMetrics.result = null;
        runMetrics.records = recordCount();
        setRunning(true);
		if (target === RunTarget.Main) {
			setMainStatus(StatusState.Working);
			setPoolStatus(StatusState.Idle);
		} else {
			setPoolStatus(StatusState.Working);
			setMainStatus(StatusState.Idle);
		}
    };

    const finalizeRun = (): void => {
        if (!runMetrics.result) {
            return;
        }

        setLatest({
            target: runMetrics.target,
            records: runMetrics.records,
            durationMs: runMetrics.durationMs,
            maxGap: runMetrics.maxDelta,
            averageFee: runMetrics.result.averageFee,
            averageScore: runMetrics.result.averageScore,
            maxFee: runMetrics.result.maxFee,
            highRiskCount: runMetrics.result.highRiskCount
        });

		if (runMetrics.target === RunTarget.Main) {
			setMainStatus(StatusState.Complete);
		}
		if (runMetrics.target === RunTarget.Pool) {
			setPoolStatus(StatusState.Complete);
		}

        setRunning(false);
        runMetrics.pendingFinalize = false;
        runMetrics.target = null;
    };

    const buildChunks = (count: number, chunks: number): ChunkRange[] => {
        const size = Math.ceil(count / chunks);
        const ranges: ChunkRange[] = [];
        for (let i = 0; i < chunks; i++) {
            const start = i * size;
            const end = Math.min(count, start + size);
            if (start >= end) {
                break;
            }
            ranges.push({ start, end, index: i });
        }
        return ranges;
    };

    const initWorkers = async (state: BufferState): Promise<void> => {
        const payload: WorkerInitPayload = {
            buffer: state.buffer,
            layout: state.layout,
            recordCount: state.recordCount
        };

        const pool = ensurePool();
        await pool.all('init', [payload]);
    };

    const runMainThread = (): void => {
        if (running()) {
            return;
        }
        setErrorMessage(null);
		beginRun(RunTarget.Main);

        let state: BufferState;
        try {
            state = prepareBuffer();
        } catch (error) {
            setErrorMessage(error instanceof Error ? error.message : String(error));
            setRunning(false);
			setMainStatus(StatusState.Idle);
            return;
        }

        const ranges = buildChunks(state.recordCount, state.chunkCount);
        const start = performance.now();
        for (const range of ranges) {
            processRange(state.dataView, range.start, range.end, state.progressView, range.index);
        }
        const summary = summarizeShipments(state.dataView, state.recordCount);
        runMetrics.durationMs = performance.now() - start;
        runMetrics.result = summary;
        runMetrics.active = false;
        runMetrics.pendingFinalize = true;
    };

    const runThreadPool = async (): Promise<void> => {
        if (running()) {
            return;
        }
        setErrorMessage(null);
		beginRun(RunTarget.Pool);

        let state: BufferState;
        try {
            state = prepareBuffer();
        } catch (error) {
            setErrorMessage(error instanceof Error ? error.message : String(error));
            setRunning(false);
			setPoolStatus(StatusState.Idle);
            return;
        }

        try {
            await initWorkers(state);
        } catch (error) {
            setErrorMessage(error instanceof Error ? error.message : String(error));
            setRunning(false);
			setPoolStatus(StatusState.Idle);
            return;
        }

        const ranges = buildChunks(state.recordCount, state.chunkCount);
        const start = performance.now();
        const pool = ensurePool();
        await Promise.all(ranges.map((range) => pool.call('processRange', [range.start, range.end, range.index])));
        const summary = summarizeShipments(state.dataView, state.recordCount);
        runMetrics.durationMs = performance.now() - start;
        runMetrics.result = summary;
        runMetrics.active = false;
        runMetrics.pendingFinalize = true;
    };

    const actions: RunActions = {
        runMainThread,
        runThreadPool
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

            if (bufferState) {
                const progress = bufferState.progressView;
                let sum = 0;
                for (let i = 0; i < bufferState.chunkCount; i++) {
                    sum += progress[i];
                }
                const percent = bufferState.chunkCount > 0 ? sum / bufferState.chunkCount : 0;
                setProgressPercent(percent);
            } else {
                setProgressPercent(0);
            }

            rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
        onCleanup(() => cancelAnimationFrame(rafId));
    });

    onCleanup(() => {
        if (pool) {
            pool.dispose();
        }
    });

    return {
        recordCount,
        threadCount,
        running,
        errorMessage,
        hasSharedArrayBuffer,
        bufferSizeLabel,
        chunkCount,
        chunkSizeLabel,
        progressLabel,
        progressWidth,
        mainStatusClass,
        mainStatusLabel,
        poolStatusClass,
        poolStatusLabel,
        tickerStyle,
        latestTarget,
        latestRecords,
        latestAvgFee,
        avgFeeClass,
        latestAvgScore,
        avgScoreClass,
        latestHighRisk,
        latestMaxFee,
        maxFeeClass,
        latestDuration,
        durationClass,
        latestGap,
        gapClass,
        setRecordCount,
        setThreadCount,
        actions
    };
};
