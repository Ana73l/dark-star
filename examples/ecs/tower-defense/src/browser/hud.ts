import { NIL_ID, assert, entityLookup, query, read, system } from '@dark-star/ecs';
import { ActiveCamera } from '@dark-star/graphics';

import { CellStatus } from '../building/build-grid';
import { BuildPreview } from '../building/build-preview.component';
import { BuildResult, Purchase } from '../building/build-result.component';
import { SelectedTower } from '../building/selected-tower.component';
import { TowerLevel } from '../building/tower-level.component';
import { TOWER_COST, TOWER_LEVELS } from '../building/tower-levels';
import { BaseHealth } from '../core/base-health.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Gold } from '../economy/gold.component';
import { WaveConfig } from '../enemy-ai/wave-config.component';
import { SECTOR_NAMES } from '../enemy-ai/path-data';
import { FIRST_WAVE_DELAY, NEXT_WAVE_DELAY, WAVES } from '../enemy-ai/waves';
import { isOverview } from '../scene/camera';
import { CameraControls } from '../scene/camera-controls.component';
import { CAMPAIGN_SECTOR } from '../terrain/campaign-terrain';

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
	[CellStatus.Open]: 'Empty cell. Click to build.',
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
		overview: element<HTMLButtonElement>('overview'),
		sector: element<HTMLSelectElement>('sector'),
		backendChoice: element<HTMLSelectElement>('backend'),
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
export const bindHud = (controls: ReturnType<typeof getHudControls>, stress: boolean, signal: AbortSignal) => {
	const { sector, overview, restart } = controls;
	sector.replaceChildren(...SECTOR_NAMES.map((name, index) => new Option(name, String(index))));
	sector.value = String(CAMPAIGN_SECTOR);
	sector.disabled = !stress;
	element('sector-control').hidden = !stress;
	overview.disabled = false;
	text(element('build-cost'), `${TOWER_COST} gold`);
	restart.addEventListener('click', () => location.reload(), { signal });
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
		read(WaveConfig),
		read(MatchState),
		read(BuildResult),
		read(BuildPreview),
		read(SelectedTower),
		activeCamera,
		entityLookup(read(TowerLevel))
	],
	(input, base, gold, wave, match, purchase, preview, selected, cameras, towers) => {
		const hud = input.hud;
		if (!hud) {
			return;
		}

		const {
			canvas, build, upgrade, pause, sector, overview, mission, waveLabel, countdown,
			restart, goldText, integrity, health, feedback, towerPanel, levelDisplay,
			damageDisplay, rangeDisplay, rateDisplay
		} = hud;
		const stress = match.phase === MatchPhase.Stress;
		const ended = match.phase === MatchPhase.Victory || match.phase === MatchPhase.Defeat;
		const preparing = match.phase === MatchPhase.Preparation;
		const playing = simulating(match);
		const placing = !!purchase.mode && playing;
		disable(pause, ended);
		disable(build, !playing);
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
			text(overview, isOverview(controls.zoom, stress) ? 'Return to battlefield' : 'Overview');
		});

		const waveNumber = wave.waveId + (preparing ? 1 : 0);
		text(waveLabel, stress ? 'Stress test' : `Ironwood · Wave ${waveNumber} of ${WAVES.length}`);
		hide(countdown, !preparing);
		hide(restart, !ended);
		if (preparing) {
			countdown.max = wave.waveId === 0 ? FIRST_WAVE_DELAY : NEXT_WAVE_DELAY;
			countdown.value = wave.countdown;
		}
		if (ended) {
			text(mission, match.phase === MatchPhase.Victory ? 'Stronghold held' : 'Stronghold lost');
		} else if (match.paused) {
			text(mission, 'Paused');
		} else if (preparing) {
			text(mission, `Next wave in ${Math.ceil(wave.countdown)}s`);
		} else {
			text(mission, stress ? 'Battlefield stress test' : 'Assault underway');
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
			  (stress ? buildMessages[Purchase.ChoosePad] : buildMessages[Purchase.Blocked])
			: '';
		const hint = preparing && wave.waveId === 0 ? 'Build cannons before the first wave.' : '';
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
