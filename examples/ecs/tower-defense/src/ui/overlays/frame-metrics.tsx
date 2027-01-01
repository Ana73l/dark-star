import { Show } from 'solid-js';
import { useWorld } from '@dark-star/solid';

import type { GameOptions } from '../../browser/game-options';

/** One sample from the browser loop. CPU times are averages over the reporting interval. */
export interface FrameStats {
	readonly fps: number;
	readonly drawn: number;
	readonly tick: number;
	readonly draw: number;
	readonly gpu?: number;
}

/** The frame loop reports timings independently of the ECS tick and its gameplay counters. */
export const FrameMetrics = (props: { stats?: FrameStats; renderer: GameOptions['renderer'] }) => {
	const workers = useWorld().threads.ecsCount;
	const backend = props.renderer === 'webgpu' ? 'WebGPU' : 'WebGL2';

	return (
		<aside class="telemetry" aria-label="Performance">
			<Show when={props.stats}>{sample => <>
				<div id="status">
					<strong>{sample().fps} fps</strong> · {sample().drawn.toLocaleString()} drawn · {workers ? workers + ' workers' : '1 thread'}
				</div>
				<div id="metrics">
					{backend} · {sample().tick.toFixed(2)} ms tick · {sample().draw.toFixed(2)} ms draw CPU
					<Show when={sample().gpu !== undefined}> · {sample().gpu?.toFixed(2)} ms GPU</Show>
				</div>
			</>}</Show>
		</aside>
	);
};
