import { Show, createMemo, onCleanup } from 'solid-js';
import type { EntityId } from '@dark-star/ecs';
import { useComponent, useEmit, useSingleton, useWorld } from '@dark-star/solid';

import { queueCameraAction } from '../browser/input';
import { CellStatus } from '../building/build-grid';
import { BuildModeRequested } from '../building/build-mode-requested.event';
import { BuildPreview } from '../building/build-preview.component';
import { BuildResult, Purchase } from '../building/build-result.component';
import { SelectedTower } from '../building/selected-tower.component';
import { TowerLevel } from '../building/tower-level.component';
import { TOWER_COST, TOWER_LEVELS } from '../building/tower-levels';
import { UpgradeRequested } from '../building/upgrade-requested.event';
import { Battlefield } from '../config/battlefield.resource';
import { BaseHealth } from '../core/base-health.component';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Gold } from '../economy/gold.component';
import { isOverview } from '../scene/camera';
import { CameraControls } from '../scene/camera-controls.component';
import { CameraAction } from '../scene/camera-input.event';

import { Coin } from './emblems';
import { Minimap } from './minimap';
import { Sectors } from './settings';

const stronghold = new URL('../../assets/ui/castle.webp', import.meta.url).href;
const cannons = TOWER_LEVELS.map((_, rank) =>
	new URL(`../../assets/ui/cannon-${rank + 1}.webp`, import.meta.url).href
);

const messages: Record<number, string> = {
	[Purchase.Built]: 'Cannon built.',
	[Purchase.Upgraded]: 'Cannon upgraded.',
	[Purchase.Occupied]: 'That building position is occupied.',
	[Purchase.InsufficientGold]: `You need ${TOWER_COST} gold to build here.`,
	[Purchase.Paused]: 'Building is paused.',
	[Purchase.ChoosePad]: 'Choose a blue pad on the high ground.',
	[Purchase.Blocked]: 'Choose a grass tile beside the road.'
};

const Stat = (props: { name: string; value: number; upgrade?: number }) => (
	<div>
		<dt>{props.name}</dt>
		<dd>{props.value}{props.upgrade !== undefined && ' → ' + props.upgrade}</dd>
	</div>
);

/** Follow the selected entity until it changes or loses its tower component. */
export const CommandPanel = (props: { camera?: EntityId }) => {
	const world = useWorld();
	const map = world.resources.get(Battlefield);
	const health = useSingleton(BaseHealth);
	const match = useSingleton(MatchState);
	const gold = useSingleton(Gold, row => row.value);
	const purchase = useSingleton(BuildResult);
	const cell = useSingleton(BuildPreview, preview => preview.cell);
	const selected = useSingleton(SelectedTower, row => row.id);
	const rank = useComponent(selected, TowerLevel, level => level.rank);
	const camera = useComponent(() => props.camera, CameraControls);
	const toggleBuild = useEmit(BuildModeRequested);
	const upgrade = useEmit(UpgradeRequested);
	const playing = createMemo(() => {
		const state = match();
		return !!state && simulating(state);
	});
	const placing = createMemo(() => !!purchase()?.mode && playing());
	const portrait = createMemo(() => {
		const level = rank();
		if (placing()) {
			return cannons[0];
		}
		return level === undefined ? stronghold : cannons[level];
	});
	const current = () => TOWER_LEVELS[rank() ?? 0];
	const next = createMemo(() => {
		const level = rank();
		return level === undefined ? undefined : TOWER_LEVELS[level + 1];
	});
	const canUpgrade = () => playing() && (gold() ?? 0) >= (next()?.cost ?? Infinity);
	const canBuild = !!map.buildArea || map.pads.length > 0;
	const overview = createMemo(() => {
		const controls = camera();
		return !!controls && isOverview(controls);
	});
	const viewLabel = () => map.camera.overview ? (overview() ? 'Return' : 'Overview') : 'Reset view';
	const feedback = createMemo(() => {
		if (overview()) {
			return 'Select a location on the battlefield to inspect it.';
		}
		const status = messages[purchase()?.status ?? Purchase.None];
		if (status) {
			return status;
		}
		if (placing() && cell() === CellStatus.Occupied) {
			return messages[Purchase.Occupied];
		}
		if (placing() && cell() === CellStatus.Open) {
			return 'Place a cannon here.';
		}
		if (placing()) {
			return messages[map.buildArea ? Purchase.Blocked : Purchase.ChoosePad];
		}
		if (rank() !== undefined) {
			return next() ? 'Upgrade to improve damage, range and firing speed.' : 'This cannon is fully upgraded.';
		}
		return map.buildArea ? 'Build cannons along the road to defend the keep.' : 'Build on blue pads to guard the approaches.';
	});

	const build = () => {
		if (canBuild && playing()) {
			void toggleBuild({ toggle: 1 });
		}
	};
	const improve = () => {
		if (canUpgrade()) {
			void upgrade({ tower: selected() });
		}
	};
	const changeView = () => queueCameraAction(world, CameraAction.Overview);
	const shortcut = (event: KeyboardEvent) => {
		if (event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
			event.target instanceof HTMLSelectElement || document.querySelector('dialog[open]')) {
			return;
		}
		switch (event.code) {
			case 'KeyB':
				build();
				break;
			case 'KeyU':
				improve();
				break;
			case 'KeyM':
				changeView();
				break;
			case 'Escape':
				if (placing()) {
					build();
				}
				break;
		}
	};
	window.addEventListener('keydown', shortcut);
	onCleanup(() => window.removeEventListener('keydown', shortcut));

	return (
		<footer class="dock" aria-label="Command panel">
			<div class="map-frame panel">
				<Minimap camera={props.camera} />
			</div>
			<section class="selection panel" aria-label="Selection" classList={{ placing: placing() }}>
				<div class="portrait inset">
					<Show when={portrait()} keyed>
						{src => <img src={src} alt="" draggable={false} />}
					</Show>
				</div>
				<div class="details">
					<Show when={rank() !== undefined || placing()} fallback={<>
						<h2>Stronghold</h2>
						<div class="health" id="health" role="meter" aria-label="Stronghold health" aria-valuenow={health()?.current} aria-valuemax={health()?.max}>
							<i style={{ width: (health()?.current ?? 0) / (health()?.max || 1) * 100 + '%' }} />
							<span>{health()?.current} / {health()?.max}</span>
						</div>
					</>}>
						<div id="tower-panel">
							<h2>{placing() ? 'Build cannon' : 'Cannon'} <small id="tower-level">Level {(rank() ?? 0) + 1}</small></h2>
							<dl>
								<Stat name="Damage" value={current().damage} upgrade={next()?.damage} />
								<Stat name="Range" value={current().range} upgrade={next()?.range} />
								<Stat name="Shots/s" value={current().shotsPerSecond} upgrade={next()?.shotsPerSecond} />
							</dl>
						</div>
					</Show>
					<p id="feedback" aria-live="polite">{feedback()}</p>
				</div>
			</section>
			<nav class="commands panel" aria-label="Commands">
				<Show when={canBuild}>
					<button id="build" class="command" disabled={!playing()} aria-pressed={placing()} onClick={build}
						aria-label={placing() ? 'Cancel placement' : 'Build cannon'}>
						<span class="icon cannon"><kbd>B</kbd></span>
						{placing() ? 'Cancel' : 'Cannon'}
						<span class="cost"><Coin />{TOWER_COST}</span>
					</button>
				</Show>
				<Show when={map.buildArea}>
					<button id="upgrade" class="command" disabled={!canUpgrade()} onClick={improve}
						title={rank() === undefined ? 'Select a cannon to upgrade it' : 'Upgrade selected cannon'}>
						<span class="icon hammer"><kbd>U</kbd></span>
						Upgrade
						<span class="cost">
							<Show when={rank() === undefined || next()} fallback="Max level">
								<Coin />{next()?.cost ?? TOWER_LEVELS[1].cost}
							</Show>
						</span>
					</button>
				</Show>
				<button id="overview" class="command" onClick={changeView}>
					<span class="icon map"><kbd>M</kbd></span>
					{viewLabel()}
				</button>
				<Sectors sector={camera()?.sector ?? map.camera.initialSector} />
			</nav>
		</footer>
	);
};
