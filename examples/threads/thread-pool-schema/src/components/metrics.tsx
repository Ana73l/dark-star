import { resolve, type MaybeAccessor } from './resolve';

type MetricsProps = {
	progressLabel: MaybeAccessor<string>;
	progressWidth: MaybeAccessor<string>;
};

export const Metrics = (props: MetricsProps) => (
	<div class="metrics">
		<div class="metric">
			<div>Pool progress</div>
			<div class="bar">
				<span style={() => ({ width: resolve(props.progressWidth) })}>
					{resolve(props.progressLabel)}
				</span>
			</div>
		</div>
	</div>
);
