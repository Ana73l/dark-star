import { For, Show } from 'solid-js';
import { useEmit, useSingleton, useWorld } from '@dark-star/solid';

import { queueCameraAction } from '../../browser/input';
import { BuildModeRequested } from '../../building/build-mode-requested.event';
import { TOWER_COST, TOWER_LEVELS } from '../../building/tower-levels';
import { UpgradeRequested } from '../../building/upgrade-requested.event';
import { Battlefield } from '../../config/battlefield.resource';
import { Gold } from '../../economy/gold.component';
import { CameraAction } from '../../scene/camera-input.event';
import { Coin } from '../emblems';

import { useCommandShortcuts } from './use-command-shortcuts';
import type { TowerSelection } from './use-tower-selection';

/** Send bookmark changes through the same input sequence as minimap clicks and gestures. */
const SectorSelect = (props: { sector?: number }) => {
	const world = useWorld();
	const { sectors, initialSector } = world.resources.get(Battlefield).camera;

	return (
		<Show when={sectors.length > 1}>
			<select
				id="sector"
				aria-label="View sector"
				value={props.sector ?? initialSector}
				onChange={event => queueCameraAction(world, CameraAction.Sector, Number(event.currentTarget.value))}
			>
				<For each={sectors}>{(sector, index) => <option value={index()}>{sector.name}</option>}</For>
			</select>
		</Show>
	);
};

interface CommandProps {
	readonly selection: TowerSelection;
	readonly playing: boolean;
	readonly overview: boolean;
	readonly sector?: number;
}

/** Send requests to gameplay systems, which check the current balance and tower before purchase. */
export const CommandButtons = (props: CommandProps) => {
	const world = useWorld();
	const map = world.resources.get(Battlefield);
	const { placing, rank, next, id } = props.selection;
	const gold = useSingleton(Gold, row => row.value);
	const toggleBuild = useEmit(BuildModeRequested);
	const requestUpgrade = useEmit(UpgradeRequested);
	const canBuild = !!map.buildArea || map.pads.length > 0;
	const canUpgrade = () => {
		const level = next();
		return !!map.buildArea && props.playing && !!level && (gold() ?? 0) >= level.cost;
	};
	const viewLabel = () => map.camera.overview ? (props.overview ? 'Return' : 'Overview') : 'Reset view';

	const build = () => {
		if (canBuild && props.playing) {
			void toggleBuild({ toggle: 1 });
		}
	};
	const upgrade = () => {
		if (canUpgrade()) {
			void requestUpgrade({ tower: id() });
		}
	};
	const changeView = () => queueCameraAction(world, CameraAction.Overview);
	useCommandShortcuts({ build, upgrade, changeView, placing });

	return (
		<nav class="commands panel" aria-label="Commands">
			<Show when={canBuild}>
				<button
					id="build"
					class="command"
					disabled={!props.playing}
					aria-pressed={placing()}
					aria-label={placing() ? 'Cancel placement' : 'Build cannon'}
					onClick={build}
				>
					<span class="icon cannon"><kbd>B</kbd></span>
					{placing() ? 'Cancel' : 'Cannon'}
					<span class="cost"><Coin />{TOWER_COST}</span>
				</button>
			</Show>
			<Show when={map.buildArea}>
				<button
					id="upgrade"
					class="command"
					disabled={!canUpgrade()}
					title={rank() === undefined ? 'Select a cannon to upgrade it' : 'Upgrade selected cannon'}
					onClick={upgrade}
				>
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
			<SectorSelect sector={props.sector} />
		</nav>
	);
};
