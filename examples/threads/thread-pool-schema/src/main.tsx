import { render } from 'solid-js/web';

import { Controls } from './components/controls';
import { Metrics } from './components/metrics';
import { Results } from './components/results';
import { StatusGrid } from './components/status-grid';

import { createDemoModel } from './model';

const App = () => {
	const model = createDemoModel();
	const { runMainThread, runThreadPool } = model.actions;

	return (
		<div class="panel">
			<h1>Thread pool shipping pricing</h1>
			<p class="subtitle">
				Populate a SharedArrayBuffer with AoS records and price them either on the main
				thread or across a worker pool.
			</p>
			<div class="buttons">
				<button class="button" onClick={runMainThread} disabled={model.running() || !model.hasSharedArrayBuffer}>
					Run on main thread
				</button>
				<button class="button secondary" onClick={runThreadPool} disabled={model.running() || !model.hasSharedArrayBuffer}>
					Run on thread pool
				</button>
			</div>
			<Controls
				recordCount={model.recordCount}
				recordSizeLabel={model.bufferSizeLabel}
				chunkCount={model.chunkCount}
				chunkSizeLabel={model.chunkSizeLabel}
				threadCount={model.threadCount}
				running={model.running}
				onRecordCountChange={model.setRecordCount}
				onThreadCountChange={model.setThreadCount}
			/>
			<div class="summary">
				Schema fields: <strong>id</strong>, <strong>weightKg</strong>, <strong>distanceKm</strong>,{' '}
				<strong>priority</strong>, <strong>risk</strong>, <strong>fee</strong>, <strong>score</strong>.
				Workers compute fee + score and write results directly into the shared buffer.
			</div>
			{!model.hasSharedArrayBuffer ? (
				<div class="note">
					SharedArrayBuffer is not available. Enable cross-origin isolation (COOP/COEP)
					to run this demo.
				</div>
			) : null}
			{model.errorMessage() ? <div class="note">{model.errorMessage()}</div> : null}
			<StatusGrid
				mainStatusClass={model.mainStatusClass}
				mainStatusLabel={model.mainStatusLabel}
				poolStatusClass={model.poolStatusClass}
				poolStatusLabel={model.poolStatusLabel}
				tickerStyle={model.tickerStyle}
			/>
			<Metrics progressLabel={model.progressLabel} progressWidth={model.progressWidth} />
			<Results
				target={model.latestTarget}
				records={model.latestRecords}
				averageFee={model.latestAvgFee}
				averageFeeClass={model.avgFeeClass}
				averageScore={model.latestAvgScore}
				averageScoreClass={model.avgScoreClass}
				highRiskCount={model.latestHighRisk}
				maxFee={model.latestMaxFee}
				maxFeeClass={model.maxFeeClass}
				duration={model.latestDuration}
				durationClass={model.durationClass}
				maxGap={model.latestGap}
				maxGapClass={model.gapClass}
			/>
		</div>
	);
};

const root = document.getElementById('app');
if (!root) {
	throw new Error('Missing #app container');
}

render(() => (<App /> as unknown as any), root);
