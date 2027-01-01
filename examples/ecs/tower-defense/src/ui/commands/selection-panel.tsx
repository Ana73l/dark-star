import { Show, createMemo } from 'solid-js';
import { useSingleton, useWorld } from '@dark-star/solid';

import { BuildPreview } from '../../building/build-preview.component';
import { TOWER_LEVELS } from '../../building/tower-levels';
import { Battlefield } from '../../config/battlefield.resource';
import { BaseHealth } from '../../core/base-health.component';

import { selectionFeedback } from './feedback';
import type { TowerSelection } from './use-tower-selection';

const stronghold = new URL('../../../assets/ui/castle.webp', import.meta.url).href;
const cannons = TOWER_LEVELS.map((_, rank) =>
	new URL(`../../../assets/ui/cannon-${rank + 1}.webp`, import.meta.url).href
);

/** Only restart the captured turn when the displayed building changes. */
const Portrait = (props: { rank?: number }) => (
	<div class="portrait">
		<div class="portrait-window">
			<Show when={props.rank === undefined ? stronghold : cannons[props.rank]} keyed>
				{src => <img src={src} alt="" draggable={false} />}
			</Show>
		</div>
	</div>
);

const StrongholdDetails = () => {
	const health = useSingleton(BaseHealth);
	const percent = () => (health()?.current ?? 0) / (health()?.max || 1) * 100;

	return (
		<>
			<h2>Stronghold</h2>
			<div
				class="health"
				id="health"
				role="meter"
				aria-label="Stronghold health"
				aria-valuenow={health()?.current}
				aria-valuemax={health()?.max}
			>
				<i style={{ width: percent() + '%' }} />
				<span>{health()?.current} / {health()?.max}</span>
			</div>
		</>
	);
};

const Stat = (props: { name: string; value: number; upgrade?: number }) => (
	<div>
		<dt>{props.name}</dt>
		<dd>{props.value}{props.upgrade !== undefined && ' → ' + props.upgrade}</dd>
	</div>
);

const CannonDetails = (props: { selection: TowerSelection }) => {
	const rank = () => props.selection.rank() ?? 0;
	const current = () => TOWER_LEVELS[rank()];
	const next = props.selection.next;

	return (
		<div id="tower-panel">
			<h2>
				{props.selection.placing() ? 'Build cannon' : 'Cannon'} <small id="tower-level">Level {rank() + 1}</small>
			</h2>
			<dl>
				<Stat name="Damage" value={current().damage} upgrade={next()?.damage} />
				<Stat name="Range" value={current().range} upgrade={next()?.range} />
				<Stat name="Shots/s" value={current().shotsPerSecond} upgrade={next()?.shotsPerSecond} />
			</dl>
		</div>
	);
};

/** Preview the first cannon during placement and return to the stronghold when selection clears. */
export const SelectionPanel = (props: { selection: TowerSelection; overview: boolean }) => {
	const map = useWorld().resources.get(Battlefield);
	const cell = useSingleton(BuildPreview, preview => preview.cell);
	const { placing, rank, next, status } = props.selection;
	const feedback = createMemo(() => selectionFeedback({
		overview: props.overview,
		grid: !!map.buildArea,
		status: status(),
		placing: placing(),
		cell: cell(),
		selected: rank() !== undefined,
		maxLevel: !next()
	}));

	return (
		<section class="selection panel" aria-label="Selection" classList={{ placing: placing() }}>
			<Portrait rank={placing() ? 0 : rank()} />
			<div class="details">
				<Show when={rank() !== undefined || placing()} fallback={<StrongholdDetails />}>
					<CannonDetails selection={props.selection} />
				</Show>
				<p id="feedback" aria-live="polite">{feedback()}</p>
			</div>
		</section>
	);
};
