import { resolve, type MaybeAccessor } from './resolve';

type StatusGridProps = {
	mainStatusClass: MaybeAccessor<string>;
	mainStatusLabel: MaybeAccessor<string>;
	poolStatusClass: MaybeAccessor<string>;
	poolStatusLabel: MaybeAccessor<string>;
	tickerStyle: MaybeAccessor<{ left: string }>;
};

export const StatusGrid = (props: StatusGridProps) => (
	<div class="status-grid">
		<div>
			Main thread status: <span class={resolve(props.mainStatusClass)}>{resolve(props.mainStatusLabel)}</span>
		</div>
		<div>
			Thread pool status: <span class={resolve(props.poolStatusClass)}>{resolve(props.poolStatusLabel)}</span>
		</div>
		<div class="ticker-track">
			<div class="ticker-dot" style={resolve(props.tickerStyle)}></div>
		</div>
	</div>
);
