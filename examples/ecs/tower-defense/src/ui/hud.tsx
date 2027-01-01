import { Show, createMemo, createSignal, onCleanup } from 'solid-js';
import { render } from 'solid-js/web';
import { AssetStatus } from '@dark-star/assets';
import { query, type World } from '@dark-star/ecs';
import { ActiveCamera } from '@dark-star/graphics';
import { WorldProvider, useCount, useEmit, useQuery, useSingleton, useWorld } from '@dark-star/solid';

import { Enemy } from '../combat/enemy.tag';
import { Battlefield } from '../config/battlefield.resource';
import { creatures } from '../config/creatures';
import { BaseHealth } from '../core/base-health.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { PauseRequested } from '../core/pause-requested.event';
import { Gold } from '../economy/gold.component';
import { WaveState } from '../enemy-ai/wave-state.component';
import { CameraControls } from '../scene/camera-controls.component';
import { WaveLoad } from '../scene/wave-load.resource';

import { CommandPanel } from './command-panel';
import { Coin, Hostiles, Keep, crest } from './emblems';
import { Metrics, Settings, type FrameStats } from './settings';

const enemies = query().with(Enemy);
const cameras = query().with(ActiveCamera, CameraControls);

/** Only the counter needs enemy membership. Even a full stress formation never becomes a list of UI nodes. */
const Resources = () => {
	const count = useCount(enemies);
	const gold = useSingleton(Gold, row => row.value.toLocaleString());
	const health = useSingleton(BaseHealth, row => row.current.toLocaleString());

	return (
		<div class="resources">
			<span title="Gold" aria-label="Gold"><Coin /><b id="gold">{gold()}</b></span>
			<span title="Stronghold health" aria-label="Stronghold health"><Keep /><b id="integrity">{health()}</b></span>
			<span title="Enemies on the field" aria-label="Enemies on the field"><Hostiles /><b>{count().toLocaleString()}</b></span>
		</div>
	);
};

const Hud = (props: { stats?: FrameStats }) => {
	const world = useWorld();
	const map = world.resources.get(Battlefield);
	const params = new URL(location.href).searchParams;
	const showStats = params.has('profile') || params.get('mode') === 'stress';
	const camerasInPlay = useQuery(cameras);
	const match = useSingleton(MatchState);
	const wave = useSingleton(WaveState);
	const pause = useEmit(PauseRequested);
	const load = world.resources.get(WaveLoad);
	// The loader is an asynchronous browser resource. Sample its status at the same boundary as ECS snapshots.
	const [failed, setFailed] = createSignal(false);
	onCleanup(world.onAfterTick(() => setFailed(load.status === AssetStatus.Failed)));

	const ended = () => match()?.phase === MatchPhase.Defeat || match()?.phase === MatchPhase.Victory;
	const preparing = () => match()?.phase === MatchPhase.Preparation;
	const index = createMemo(() => wave()?.index ?? 0);
	const formation = () => map.waves[index()];
	const title = createMemo(() => {
		const roster = formation().creatures;
		return roster.length === 1 ? creatures[roster[0]].name : map.objective;
	});
	const status = createMemo(() => {
		if (ended()) {
			return match()?.phase === MatchPhase.Victory ? 'Stronghold held' : 'Stronghold lost';
		}
		if (failed()) {
			return 'Could not load the next wave';
		}
		if (match()?.paused) {
			return 'Paused';
		}
		if (preparing()) {
			const seconds = Math.ceil(wave()?.countdown ?? 0);
			return seconds > 0 ? 'Next wave in ' + seconds + 's' : 'Loading next wave…';
		}
		return title();
	});
	const restart = () => {
		if (failed()) {
			load.status = AssetStatus.Unloaded;
		} else {
			location.reload();
		}
	};
	return (
		<>
			<header class="bar">
				<div class="brand">
					<img class="crest" src={crest} alt="" />
					<div><small>Tower Defense</small><h1>{map.name}</h1></div>
				</div>
				<section class="mission" aria-label="Mission">
					<div id="wave-label">
						{map.waves.length > 1 ? `Wave ${index() + 1} / ${map.waves.length}` : 'Endless assault'}
						<Show when={preparing() && map.waves.length > 1}>
							<span class="formation"> · {title()}</span>
						</Show>
					</div>
					<div id="mission-state">{status()}</div>
					<Show when={preparing() && formation().delay > 0}>
						<progress id="countdown" max={formation().delay} value={wave()?.countdown ?? 0} aria-label="Preparation time left" />
					</Show>
				</section>
				<div class="right">
					<Resources />
					<div class="tools">
						<button class="metal" id="pause" classList={{ resume: !!match()?.paused }}
							disabled={ended()} onClick={() => void pause({ toggle: 1 })}
							aria-label={match()?.paused ? 'Resume' : 'Pause'} title={match()?.paused ? 'Resume' : 'Pause'} />
						<Settings stats={props.stats} showStats={!showStats} />
					</div>
				</div>
			</header>
			<Show when={showStats}><Metrics stats={props.stats} /></Show>
			<Show when={ended() || failed()}>
				<section class="result panel" role="status">
					<h2>{status()}</h2>
					<button id="restart" class="metal primary" onClick={restart}>{failed() ? 'Retry download' : 'Play again'}</button>
				</section>
			</Show>
			<CommandPanel camera={camerasInPlay()[0]} />
		</>
	);
};

/** Mount once after startup and return a sink for the frame loop's sampled renderer measurements. */
export const mountHud = (root: HTMLElement, world: World) => {
	const [stats, report] = createSignal<FrameStats>();
	root.replaceChildren();
	const unmount = render(() => (
		<WorldProvider world={world}>
			<Hud stats={stats()} />
		</WorldProvider>
	), root);

	world.onDispose(unmount);
	return report;
};

/** Keep a path back to the default backend even if the requested renderer could not start. */
export const showError = (root: HTMLElement, error: unknown): void => {
	const fallback = new URL(location.href);
	fallback.searchParams.delete('renderer');
	root.replaceChildren();
	render(() => (
		<section class="result panel" role="alert">
			<h2>Battlefield unavailable</h2>
			<p>{error instanceof Error ? error.message : String(error)}</p>
			<a class="metal" href={fallback.href}>Retry with WebGL2</a>
		</section>
	), root);
};
