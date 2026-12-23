import { AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld } from '@dark-star/ecs';
import { Geometry3 } from '@dark-star/geometry3';
import { Graphics } from '@dark-star/graphics';
import { BrowserMouse } from '@dark-star/input';
import { Kinematics3 } from '@dark-star/kinematics3';
import { Render, type RenderOptions } from '@dark-star/render';
import { Spatial3 } from '@dark-star/spatial';
import { Transforms3 } from '@dark-star/transforms3';

import { CorePlugin } from './core/core.plugin';
import { CombatPlugin } from './combat/combat.plugin';
import { EnemyIndex } from './combat/enemy-index';
import { EconomyPlugin } from './economy/economy.plugin';
import { EnemyAiPlugin } from './enemy-ai/enemy-ai.plugin';
import { BuildingPlugin } from './building/building.plugin';
import { ProjectilesPlugin } from './projectiles/projectiles.plugin';
import { toLinear } from './scene/color';
import { updatePlacement } from './scene/overlay.system';
import { PresentationPlugin } from './scene/presentation.plugin';
import { commitScene, createCameraFraming, createFaceCamera } from './scene/scene.system';

import { BattlefieldPlugin } from './battlefield.plugin';
import { applyBrowserInput, BrowserControls } from './browser/input';

/** Configures the gameplay systems and shared presentation components. */
export const createBattlefield = () =>
	createWorld()
		.useThreads(4, import.meta.url)
		.addPlugin(CorePlugin)
		.addPlugin(Transforms3)
		.addPlugin(AssetsPlugin)
		.addPlugin(Graphics)
		.addPlugin(Kinematics3)
		.addPlugin(Geometry3)
		.addPlugin(Spatial3([EnemyIndex]))
		.addPlugin(CombatPlugin)
		.addPlugin(ProjectilesPlugin)
		.addPlugin(EnemyAiPlugin)
		.addPlugin(BuildingPlugin)
		.addPlugin(EconomyPlugin)
		.addPlugin(PresentationPlugin)
		.addPlugin(BattlefieldPlugin);

/** The browser supplies the output surface. Workers register the same systems without a canvas. */
export const createShowcase = (
	options: Pick<RenderOptions, 'canvas' | 'backend' | 'profile'> = {}
) => {
	const framing = createCameraFraming(options.canvas);
	const renderer = Render({
		...options,
		clearColor: [toLinear(0.045), toLinear(0.066), toLinear(0.092)],
		spatial: EnemyIndex,
		after: [framing, updatePlacement]
	});
	const builder = createBattlefield()
		.addPlugin(BrowserMouse({ target: 'canvas' }))
		.registerResource(BrowserControls)
		.registerSystem(applyBrowserInput)
		.registerSystem(commitScene)
		.registerSystem(framing)
		.registerSystem(createFaceCamera(renderer))
		.registerSystem(updatePlacement)
		.addPlugin(renderer);

	return { builder, renderer };
};

export default () => createShowcase().builder;
