import { For } from 'solid-js';
import type { EntityId } from '@dark-star/ecs';
import { OrbitCamera3 } from '@dark-star/graphics';
import { useComponent, useWorld } from '@dark-star/solid';

import { queueCameraAction } from '../../browser/input';
import { Battlefield } from '../../config/battlefield.resource';
import { CameraAction } from '../../scene/camera-input.event';

import { crest } from '../emblems';

const tree = new URL('../../../assets/ui/tree.png', import.meta.url).href;
const WIDTH = 200;
const HEIGHT = 132;
const GROVE_SIZE = 16;

/**
 * Draw each route once from the same world coordinates the formations follow.
 * North is negative Z. The reticle follows the camera pivot even while orbiting.
 */
export const Minimap = (props: { camera?: EntityId }) => {
	const world = useWorld();
	const { camera, routes, groves } = world.resources.get(Battlefield);
	const { minX, maxX, minZ, maxZ } = camera.bounds;
	const scaleX = WIDTH / (maxX - minX);
	const scaleZ = HEIGHT / (maxZ - minZ);
	const mapX = (x: number) => (x - minX) * scaleX;
	const mapY = (z: number) => (z - minZ) * scaleZ;
	const paths = routes.map(route => route.map(point => mapX(point.x) + ',' + mapY(point.z)).join(' '));
	const keep = camera.overview ?? routes[0][routes[0].length - 1];
	const pivot = useComponent(() => props.camera, OrbitCamera3);
	const focus = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
		const rect = event.currentTarget.getBoundingClientRect();
		const u = event.detail ? (event.clientX - rect.left) / rect.width : 0.5;
		const v = event.detail ? (event.clientY - rect.top) / rect.height : 0.5;
		queueCameraAction(world, CameraAction.Focus, minX + u * (maxX - minX), minZ + v * (maxZ - minZ));
	};

	return (
		<button class="minimap inset" aria-label="Focus camera on minimap" title="Select a location to move the camera" onClick={focus}>
			<svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
				<For each={groves}>{grove =>
					<image
						href={tree}
						x={mapX(grove.x) - GROVE_SIZE / 2}
						y={mapY(grove.z) - GROVE_SIZE / 2}
						width={GROVE_SIZE}
						height={GROVE_SIZE}
					/>
				}</For>
				<For each={paths}>{points => <>
					<polyline points={points} fill="none" stroke="#573a24" stroke-width="8" stroke-linejoin="round" />
					<polyline points={points} fill="none" stroke="#e2bb70" stroke-width="5" stroke-linejoin="round" />
				</>}</For>
				<For each={routes}>{route =>
					<circle cx={mapX(route[0].x)} cy={mapY(route[0].z)} r="5" fill="#b92e24" stroke="#ffb88b" stroke-width="2" />
				}</For>
				<image class="stronghold" href={crest} x={mapX(keep.x) - 11} y={mapY(keep.z) - 11} width="22" height="22" />
				<g transform={`translate(${mapX(pivot()?.targetX ?? minX)} ${mapY(pivot()?.targetZ ?? minZ)})`}>
					<rect x="-16" y="-11" width="32" height="22" stroke="#133b64" stroke-width="2" fill="none" />
				</g>
			</svg>
		</button>
	);
};
