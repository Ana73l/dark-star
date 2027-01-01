import { For, Show } from 'solid-js';
import { ShadowSettings3 } from '@dark-star/render';
import { useSingleton, useWorld } from '@dark-star/solid';

import { BrowserControls, queueCameraAction } from '../browser/input';
import { Battlefield } from '../config/battlefield.resource';
import { CameraAction } from '../scene/camera-input.event';

export interface FrameStats {
	readonly fps: number;
	readonly drawn: number;
	readonly tick: number;
	readonly draw: number;
	readonly gpu?: number;
}

/** Performance telemetry is sampled less often than the gameplay counters. */
export const Metrics = (props: { stats?: FrameStats }) => {
	const workers = useWorld().threads.ecsCount;
	const backend = new URL(location.href).searchParams.get('renderer') === 'webgpu' ? 'WebGPU' : 'WebGL2';

	return (
		<aside class="telemetry" aria-label="Performance">
			<Show when={props.stats}>{sample => <>
				<div id="status">
					<strong>{sample().fps} fps</strong> · {sample().drawn.toLocaleString()} drawn · {workers ? workers + ' workers' : '1 thread'}
				</div>
				<div id="metrics">
					{backend} · {sample().tick.toFixed(2)} ms tick · {sample().draw.toFixed(2)} ms draw CPU
					{sample().gpu !== undefined && ' · ' + sample().gpu!.toFixed(2) + ' ms GPU'}
				</div>
			</>}</Show>
		</aside>
	);
};

/** Camera bookmarks use the same event ordering as drag, wheel and touch controls. */
export const Sectors = (props: { sector: number }) => {
	const world = useWorld();
	const { sectors } = world.resources.get(Battlefield).camera;

	return (
		<Show when={sectors.length > 1}>
			<select id="sector" aria-label="View sector" value={props.sector}
				onChange={event => queueCameraAction(world, CameraAction.Sector, Number(event.currentTarget.value))}>
				<For each={sectors}>{(sector, index) => <option value={index()}>{sector.name}</option>}</For>
			</select>
		</Show>
	);
};

/** Keep graphics preferences in the URL so a refresh restores the selected backend and shadows. */
export const Settings = (props: { stats?: FrameStats; showStats: boolean }) => {
	const world = useWorld();
	const input = world.resources.get(BrowserControls);
	const { camera } = world.resources.get(Battlefield);
	const shadows = useSingleton(ShadowSettings3, settings => settings.enabled);
	const url = new URL(location.href);
	const stress = url.searchParams.get('mode') === 'stress';
	const alternate = new URL(url);
	alternate.searchParams.delete('shadows');
	if (stress) {
		alternate.searchParams.delete('mode');
		alternate.searchParams.delete('enemies');
	} else {
		alternate.searchParams.set('mode', 'stress');
	}

	const toggleShadows = (enabled: boolean) => {
		input.shadows = enabled;
		url.searchParams.set('shadows', enabled ? 'on' : 'off');
		history.replaceState(null, '', url.href);
	};
	const changeBackend = (name: string) => {
		url.searchParams.set('renderer', name);
		location.href = url.href;
	};
	let menu!: HTMLDialogElement;

	return (
		<>
			<button id="menu" class="metal" aria-haspopup="dialog" aria-label="Game menu" title="Game menu"
				onClick={() => menu.showModal()}>
				<span>Menu</span>
			</button>
			<dialog ref={menu} class="panel" aria-labelledby="menu-title">
				<h2 id="menu-title">Game menu</h2>
				<label>Graphics
					<select id="backend" value={url.searchParams.get('renderer') ?? 'webgl2'}
						onChange={event => changeBackend(event.currentTarget.value)}>
						<option value="webgl2">WebGL2</option>
						<option value="webgpu">WebGPU</option>
					</select>
				</label>
				<label>Dynamic shadows
					<input type="checkbox" id="shadows" checked={shadows()} onChange={event => toggleShadows(event.currentTarget.checked)} />
				</label>
				<p id="camera-help">
					{camera.orbit ? 'Drag to orbit. Shift-drag or use two fingers to pan.' : 'Drag to pan. Tap a cannon to inspect it.'}
					{' '}Scroll or pinch to zoom. Select a location on the map to move there.
				</p>
				<Show when={props.showStats}><Metrics stats={props.stats} /></Show>
				<a id="mode" class="metal" href={alternate.href}>{stress ? 'Play campaign' : 'Run stress test'}</a>
				<button class="metal primary" onClick={() => menu.close()}>Back to game</button>
			</dialog>
		</>
	);
};
