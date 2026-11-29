import { resolve, type MaybeAccessor } from './resolve';

type ControlsProps = {
	recordCount: MaybeAccessor<number>;
	recordSizeLabel: MaybeAccessor<string>;
	chunkCount: MaybeAccessor<number>;
	chunkSizeLabel: MaybeAccessor<string>;
	threadCount: MaybeAccessor<number>;
	running: MaybeAccessor<boolean>;
	onRecordCountChange: (value: number) => void;
	onThreadCountChange: (value: number) => void;
};

export const Controls = (props: ControlsProps) => (
	<div class="controls">
		<div class="control-block">
			<label class="control-label" for="record-count">
				Records
			</label>
			<input
				id="record-count"
				type="number"
				min="100000"
				step="100000"
				value={resolve(props.recordCount)}
				disabled={resolve(props.running)}
				onInput={(event) => {
					const next = Number(event.currentTarget.value.replace(/,/g, ''));
					if (Number.isFinite(next) && next > 0) {
						props.onRecordCountChange(Math.floor(next));
					}
				}}
			/>
			<span class="control-hint">Buffer size: {resolve(props.recordSizeLabel)}</span>
		</div>
		<div class="control-block">
			<label class="control-label" for="thread-count">
				Pool threads
			</label>
			<input
				id="thread-count"
				type="number"
				min="1"
				step="1"
				value={resolve(props.threadCount)}
				disabled={resolve(props.running)}
				onInput={(event) => {
					const next = Number(event.currentTarget.value.replace(/,/g, ''));
					if (Number.isFinite(next) && next > 0) {
						props.onThreadCountChange(Math.floor(next));
					}
				}}
			/>
			<span class="control-hint">
				Chunks: {resolve(props.chunkCount)} &middot; {resolve(props.chunkSizeLabel)}
			</span>
		</div>
	</div>
);
