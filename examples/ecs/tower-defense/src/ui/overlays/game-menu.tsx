import type { ParentProps } from 'solid-js';
import { ShadowSettings3 } from '@dark-star/render';
import { useSingleton, useWorld } from '@dark-star/solid';

import type { GameOptions } from '../../browser/game-options';
import { BrowserControls } from '../../browser/input';
import { Battlefield } from '../../config/battlefield.resource';

/**
 * Apply shadow changes through the input system on the next tick. Changing renderer
 * or map starts a new world, so those controls navigate to a new launch URL.
 */
export const GameMenu = (props: ParentProps<{ options: GameOptions }>) => {
	const world = useWorld();
	const input = world.resources.get(BrowserControls);
	const { camera } = world.resources.get(Battlefield);
	const shadows = useSingleton(ShadowSettings3, settings => settings.enabled);
	const url = new URL(location.href);
	let menu!: HTMLDialogElement;

	const toggleShadows = (enabled: boolean) => {
		input.shadows = enabled;
		url.searchParams.set('shadows', enabled ? 'on' : 'off');
		history.replaceState(null, '', url.href);
	};
	const changeBackend = (name: string) => {
		url.searchParams.set('renderer', name);
		location.href = url.href;
	};

	return (
		<>
			<button
				id="menu"
				class="metal"
				aria-haspopup="dialog"
				aria-label="Game menu"
				title="Game menu"
				onClick={() => menu.showModal()}
			>
				<span>Menu</span>
			</button>
			<dialog ref={menu} class="panel" aria-labelledby="menu-title">
				<h2 id="menu-title">Game menu</h2>
				<label>
					Graphics
					<select id="backend" value={props.options.renderer} onChange={event => changeBackend(event.currentTarget.value)}>
						<option value="webgl2">WebGL2</option>
						<option value="webgpu">WebGPU</option>
					</select>
				</label>
				<label>
					Dynamic shadows
					<input
						type="checkbox"
						id="shadows"
						checked={shadows()}
						onChange={event => toggleShadows(event.currentTarget.checked)}
					/>
				</label>
				<p id="camera-help">
					{camera.orbit ? 'Drag to orbit. Shift-drag or use two fingers to pan.' : 'Drag to pan. Tap a cannon to inspect it.'}
					{' '}Scroll or pinch to zoom. Select a location on the map to move there.
				</p>
				{props.children}
				<a id="mode" class="metal" href={props.options.alternateModeUrl}>
					{props.options.stress ? 'Play campaign' : 'Run stress test'}
				</a>
				<button class="metal primary" onClick={() => menu.close()}>Back to game</button>
			</dialog>
		</>
	);
};
