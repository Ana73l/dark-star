import { AssetStatus } from '@dark-star/assets';
import { NIL_ID, assert, entityLookup, query, read, system } from '@dark-star/ecs';
import { ActiveCamera } from '@dark-star/graphics';

import { CellStatus } from '../building/build-grid';
import { BuildPreview } from '../building/build-preview.component';
import { BuildResult, Purchase } from '../building/build-result.component';
import { SelectedTower } from '../building/selected-tower.component';
import { TowerLevel } from '../building/tower-level.component';
import { TOWER_COST, TOWER_LEVELS } from '../building/tower-levels';
import type { BattlefieldPreset } from '../config/battlefield';
import { Battlefield } from '../config/battlefield.resource';
import { creatures } from '../config/creatures';
import { BaseHealth } from '../core/base-health.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Gold } from '../economy/gold.component';
import { WaveState } from '../enemy-ai/wave-state.component';
import { isOverview } from '../scene/camera';
import { CameraControls } from '../scene/camera-controls.component';
import { WaveLoad } from '../scene/wave-load.resource';

import { BrowserControls } from './input';

const activeCamera = query().with(ActiveCamera, CameraControls).select(read(CameraControls));

const buildMessages: Record<number, string> = {
	[Purchase.Built]: 'Cannon built.',
	[Purchase.Upgraded]: 'Cannon upgraded.',
	[Purchase.Occupied]: 'That building position is occupied.',
	[Purchase.InsufficientGold]: `You need ${TOWER_COST} gold to build here.`,
	[Purchase.Paused]: 'Building is paused.',
	[Purchase.ChoosePad]: 'Choose a blue pad on the high ground.',
	[Purchase.Blocked]: 'Choose a grass tile.'
};

const placementHints: Record<number, string> = {
	[CellStatus.Open]: 'Empty cell. Choose to build.',
	[CellStatus.Occupied]: 'That cell is occupied.',
	[CellStatus.Blocked]: 'Choose a grass tile.'
};

const element = <T extends HTMLElement>(id: string): T => {
	const node = document.getElementById(id) as T | null;
	assert(node, `Missing battlefield control ${id}`);

	return node;
};

const text = (node: HTMLElement, value: string): void => {
	if (node.textContent !== value) {
		node.textContent = value;
	}
};

const disable = (button: HTMLButtonElement, disabled: boolean): void => {
	if (button.disabled !== disabled) {
		button.disabled = disabled;
	}
};

const hide = (node: HTMLElement, hidden: boolean): void => {
	if (node.hidden !== hidden) {
		node.hidden = hidden;
	}
};

/** Resolves the DOM controls once after the page has loaded. */
export const getHudControls = () => {
	const canvas = document.querySelector('canvas');
	assert(canvas, 'The battlefield is missing its canvas');

	return {
		canvas,
		build: element<HTMLButtonElement>('build'),
		upgrade: element<HTMLButtonElement>('upgrade'),
		pause: element<HTMLButtonElement>('pause'),
		menu: element<HTMLButtonElement>('menu'),
		cameraHelp: element('camera-help'),
		overview: element<HTMLButtonElement>('overview'),
		sector: element<HTMLSelectElement>('sector'),
		backendChoice: element<HTMLSelectElement>('backend'),
		shadows: element<HTMLInputElement>('shadows'),
		mode: element<HTMLAnchorElement>('mode'),
		status: element('status'),
		metrics: element('metrics'),
		mission: element('mission-state'),
		waveLabel: element('wave-label'),
		countdown: element<HTMLProgressElement>('countdown'),
		restart: element<HTMLButtonElement>('restart'),
		goldText: element('gold'),
		integrity: element('integrity'),
		health: element<HTMLMeterElement>('health'),
		feedback: element('feedback'),
		towerPanel: element('tower-panel'),
		levelDisplay: element('tower-level'),
		damageDisplay: element('tower-damage'),
		rangeDisplay: element('tower-range'),
		rateDisplay: element('tower-rate')
	};
};

/** Configure the static controls once while the match is starting. */
export const bindHud = (
	controls: ReturnType<typeof getHudControls>,
	preset: BattlefieldPreset,
	signal: AbortSignal
) => {
	const { sector, overview, menu, cameraHelp } = controls;
	const { camera } = preset;
	controls.build.hidden = !preset.buildArea && !preset.pads.length;
	const pan = camera.orbit ? 'Drag to orbit · Shift-drag to pan' : 'Drag to pan';
	cameraHelp.dataset.mouse = `${camera.edgeScroll ? 'Edges pan · ' : ''}${pan} · Scroll to zoom`;
	cameraHelp.dataset.touch = camera.orbit
		? 'Drag to orbit · Two fingers to pan · Pinch to zoom'
		: 'Drag to pan · Pinch to zoom · Tap to select or build';
	cameraHelp.textContent = window.matchMedia('(pointer: coarse)').matches
		? cameraHelp.dataset.touch
		: cameraHelp.dataset.mouse;

	const closeMenu = () => menu.setAttribute('aria-expanded', 'false');
	menu.addEventListener('click', () => {
		menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true'));
	}, { signal });
	document.addEventListener('keydown', (event) => {
		if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
			closeMenu();
			menu.focus();
		}
	}, { signal });
	overview.addEventListener('click', closeMenu, { signal });
	sector.addEventListener('change', closeMenu, { signal });
	sector.replaceChildren(...camera.sectors.map(({ name }, index) => new Option(name, String(index))));
	sector.value = String(camera.initialSector);
	sector.disabled = camera.sectors.length < 2;
	element('sector-control').hidden = sector.disabled;
	overview.disabled = false;
	text(element('build-cost'), `${TOWER_COST} gold`);
};

/**
 * Both the initial paint and the scene phase read the same fields. Each gets
 * its own system descriptor so the startup pass can wait for the DOM bindings.
 */
export const createHudUpdate = () => system(
	[
		read(BrowserControls),
		read(BaseHealth),
		read(Gold),
		read(Battlefield),
		read(WaveState),
		read(WaveLoad),
		read(MatchState),
		read(BuildResult),
		read(BuildPreview),
		read(SelectedTower),
		activeCamera,
		entityLookup(read(TowerLevel))
	],
	(input, base, gold, battlefield, wave, load, match, purchase, preview, selected, cameras, towers) => {
		const hud = input.hud;
		if (!hud) {
			return;
		}

		const {
			canvas, build, upgrade, pause, sector, overview, mission, waveLabel, countdown,
			restart, goldText, integrity, health, feedback, towerPanel, levelDisplay,
			damageDisplay, rangeDisplay, rateDisplay
		} = hud;
		const { name, waves } = battlefield;
		const ended = match.phase === MatchPhase.Victory || match.phase === MatchPhase.Defeat;
		const preparing = match.phase === MatchPhase.Preparation;
		const failed = preparing && load.status === AssetStatus.Failed;
		const playing = simulating(match);
		const placing = !!purchase.mode && playing;
		disable(pause, ended);
		const canBuild = !!battlefield.buildArea || battlefield.pads.length > 0;
		disable(build, !playing || !canBuild);
		text(pause, match.paused ? 'Resume' : 'Pause');
		if (build.ariaPressed !== String(placing)) {
			build.ariaPressed = String(placing);
		}
		canvas.classList.toggle('placing', placing);
		cameras.each((controls) => {
			const value = String(controls.sector);
			if (sector.value !== value) {
				sector.value = value;
			}
			text(overview, battlefield.camera.overview
				? (isOverview(controls) ? 'Return to battlefield' : 'Overview')
				: 'Reset view');
		});

		const formation = waves[wave.index].creatures;
		const label = formation.length === 1 ? creatures[formation[0]].name : name;
		text(waveLabel, waves.length === 1 ? name : `${label} · Wave ${wave.index + 1} of ${waves.length}`);
		hide(countdown, !preparing || wave.countdown === 0);
		hide(restart, !ended && !failed);
		if (ended || failed) {
			text(restart, failed ? 'Retry download' : 'Play again');
		}
		if (preparing && wave.countdown > 0) {
			countdown.max = waves[wave.index].delay;
			countdown.value = wave.countdown;
		}
		if (ended) {
			text(mission, match.phase === MatchPhase.Victory ? 'Stronghold held' : 'Stronghold lost');
		} else if (failed) {
			text(mission, 'Could not load the next wave');
		} else if (match.paused) {
			text(mission, 'Paused');
		} else if (preparing) {
			text(mission, wave.countdown > 0 ? `Next wave in ${Math.ceil(wave.countdown)}s` : 'Loading next wave…');
		} else {
			text(mission, battlefield.objective);
		}

		text(goldText, gold.value.toLocaleString());
		text(integrity, `${base.current} / ${base.max}`);
		if (health.max !== base.max) {
			health.max = base.max;
		}
		if (health.value !== base.current) {
			health.value = base.current;
		}
		const placement = purchase.mode
			? placementHints[preview.cell] ||
			  (battlefield.buildArea ? buildMessages[Purchase.Blocked] : buildMessages[Purchase.ChoosePad])
			: '';
		const hint = canBuild && preparing && wave.index === 0 ? 'Build cannons before the first wave.' : '';
		text(feedback, ended ? '' : buildMessages[purchase.status] || placement || hint);

		const level = selected.id === NIL_ID ? null : towers.get(selected.id, TowerLevel);
		hide(towerPanel, !level || ended);
		if (level && !ended) {
			const rank = level.rank;
			const current = TOWER_LEVELS[rank];
			const next = TOWER_LEVELS[rank + 1];
			text(levelDisplay, `Level ${rank + 1} / ${TOWER_LEVELS.length}`);
			text(damageDisplay, next ? `${current.damage} → ${next.damage}` : String(current.damage));
			text(rangeDisplay, next ? `${current.range} → ${next.range}` : String(current.range));
			text(
				rateDisplay,
				next ? `${current.shotsPerSecond} → ${next.shotsPerSecond}` : String(current.shotsPerSecond)
			);
			text(upgrade, next ? `Upgrade · ${next.cost} gold` : 'Fully upgraded');
			disable(upgrade, !playing || !next || gold.value < next.cost);
		}
	}
);
