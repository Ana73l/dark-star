import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { World } from '@dark-star/ecs';
import { WorldProvider } from '@dark-star/solid';

import type { GameOptions } from '../browser/game-options';

import { CommandPanel } from './commands/command-panel';
import { EdgeCursor } from './overlays/edge-cursor';
import { FrameMetrics, type FrameStats } from './overlays/frame-metrics';
import { GameMenu } from './overlays/game-menu';
import { BattlefieldError, MatchResult } from './overlays/results';
import { StatusBar } from './status-bar/status-bar';
import { useMatch } from './use-match';

/** Profiling and stress runs keep the performance readout on screen during play. */
const Hud = (props: { options: GameOptions; stats?: FrameStats }) => {
	const match = useMatch();
	const showStats = props.options.profile || props.options.stress;
	const metrics = <FrameMetrics stats={props.stats} renderer={props.options.renderer} />;

	return (
		<>
			<StatusBar match={match}>
				<GameMenu options={props.options}>{!showStats && metrics}</GameMenu>
			</StatusBar>
			{showStats && metrics}
			<MatchResult match={match} />
			<CommandPanel playing={match.playing()} />
			<EdgeCursor />
		</>
	);
};

/** Mount once after startup and return a sink for the frame loop's sampled renderer measurements. */
export const mountHud = (root: HTMLElement, world: World, options: GameOptions) => {
	const [stats, report] = createSignal<FrameStats>();
	root.replaceChildren();
	const unmount = render(() => (
		<WorldProvider world={world}>
			<Hud options={options} stats={stats()} />
		</WorldProvider>
	), root);

	world.onDispose(unmount);
	return report;
};

/** Render a standalone recovery action after the world has released the HUD. */
export const showError = (root: HTMLElement, error: unknown): void => {
	root.replaceChildren();
	render(() => <BattlefieldError error={error} />, root);
};
