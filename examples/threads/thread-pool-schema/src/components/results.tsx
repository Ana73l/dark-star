import { resolve, type MaybeAccessor } from './resolve';

type ResultsProps = {
	target: MaybeAccessor<string>;
	records: MaybeAccessor<string>;
	averageFee: MaybeAccessor<string>;
	averageFeeClass: MaybeAccessor<string>;
	averageScore: MaybeAccessor<string>;
	averageScoreClass: MaybeAccessor<string>;
	highRiskCount: MaybeAccessor<string>;
	maxFee: MaybeAccessor<string>;
	maxFeeClass: MaybeAccessor<string>;
	duration: MaybeAccessor<string>;
	durationClass: MaybeAccessor<string>;
	maxGap: MaybeAccessor<string>;
	maxGapClass: MaybeAccessor<string>;
};

export const Results = (props: ResultsProps) => (
	<div class="results">
		<div class="result-card">
			<div class="result-title">Latest pricing run</div>
			<div class="result-row">
				<span>Run target</span>
				<span class="result-value">{resolve(props.target)}</span>
			</div>
			<div class="result-row">
				<span>Records</span>
				<span class="result-value">{resolve(props.records)}</span>
			</div>
			<div class="result-row">
				<span>Average fee</span>
				<span class={resolve(props.averageFeeClass)}>{resolve(props.averageFee)}</span>
			</div>
			<div class="result-row">
				<span>Average score</span>
				<span class={resolve(props.averageScoreClass)}>{resolve(props.averageScore)}</span>
			</div>
			<div class="result-row">
				<span>High risk count</span>
				<span class="result-value">{resolve(props.highRiskCount)}</span>
			</div>
			<div class="result-row">
				<span>Max fee</span>
				<span class={resolve(props.maxFeeClass)}>{resolve(props.maxFee)}</span>
			</div>
			<div class="result-row">
				<span>Duration</span>
				<span class={resolve(props.durationClass)}>{resolve(props.duration)}</span>
			</div>
			<div class="result-row">
				<span>Max frame gap</span>
				<span class={resolve(props.maxGapClass)}>{resolve(props.maxGap)}</span>
			</div>
		</div>
	</div>
);
