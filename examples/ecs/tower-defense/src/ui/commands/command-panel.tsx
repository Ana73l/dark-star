import { createMemo } from 'solid-js';
import { query } from '@dark-star/ecs';
import { ActiveCamera } from '@dark-star/graphics';
import { useComponent, useQuery } from '@dark-star/solid';

import { isOverview } from '../../scene/camera';
import { CameraControls } from '../../scene/camera-controls.component';

import { CommandButtons } from './command-buttons';
import { Minimap } from './minimap';
import { SelectionPanel } from './selection-panel';
import { useTowerSelection } from './use-tower-selection';

const cameras = query().with(ActiveCamera, CameraControls);

/** Keep the minimap, inspector and camera commands in sync when the active camera changes. */
export const CommandPanel = (props: { playing: boolean }) => {
	const selection = useTowerSelection(() => props.playing);
	const active = useQuery(cameras);
	const camera = () => active()[0];
	const controls = useComponent(camera, CameraControls);
	const overview = createMemo(() => {
		const view = controls();
		return !!view && isOverview(view);
	});

	return (
		<footer class="dock" aria-label="Command panel">
			<div class="map-frame panel">
				<Minimap camera={camera()} />
			</div>
			<SelectionPanel selection={selection} overview={overview()} />
			<CommandButtons
				selection={selection}
				playing={props.playing}
				overview={overview()}
				sector={controls()?.sector}
			/>
		</footer>
	);
};
