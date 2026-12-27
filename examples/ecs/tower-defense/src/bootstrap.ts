import { AssetsPlugin } from '@dark-star/assets/ecs';
import { Dispose, Startup, World, createWorld, system } from '@dark-star/ecs';
import { Geometry3 } from '@dark-star/geometry3';
import { Graphics } from '@dark-star/graphics';
import { BrowserMouse } from '@dark-star/input';
import { Kinematics3 } from '@dark-star/kinematics3';
import { Render, RenderPhase, type RenderOptions } from '@dark-star/render';
import { Spatial3 } from '@dark-star/spatial';
import { Transforms3 } from '@dark-star/transforms3';

import { createHudUpdate } from './browser/hud';
import { applyBrowserInput, BrowserControls, disposeBrowserControls } from './browser/input';
import { BuildingPlugin } from './building/building.plugin';
import { CombatPlugin } from './combat/combat.plugin';
import { EnemyIndex } from './combat/enemy-index';
import { CorePlugin } from './core/core.plugin';
import { EconomyPlugin } from './economy/economy.plugin';
import { EnemyAiPlugin } from './enemy-ai/enemy-ai.plugin';
import { ProjectilesPlugin } from './projectiles/projectiles.plugin';
import { loadBattlefieldMeshes } from './scene/battlefield-assets';
import { toLinear } from './scene/color';
import { updatePlacement } from './scene/overlay.system';
import { PresentationPlugin } from './scene/presentation.plugin';
import { commitScene, createCameraFraming, createFaceCamera } from './scene/scene.system';

import { populateBattlefield, populateTerrainAndCamera } from './battlefield';
import { BattlefieldPlugin } from './battlefield.plugin';
import { ControlsPhase, SceneCommitPhase, ScenePhase } from './phases';

/** Configures the gameplay systems and shared presentation components. */
export const createBattlefield = (stressEnemies = 0) =>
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
		.addPlugin(BattlefieldPlugin(stressEnemies));

/**
 * Loads models and seeds the scene on main before the first worker snapshot.
 * The worker factory registers the same tick systems without a canvas. A positive
 * stress population replaces the campaign countdown with a running battlefield.
 */
export const createShowcase = (
	{ stressEnemies = 0, ...options }: Pick<RenderOptions, 'canvas' | 'backend' | 'profile'> & {
		stressEnemies?: number;
	} = {}
) => {
	const seedBattlefield = system([World], (world) => {
		populateTerrainAndCamera(world, stressEnemies > 0);
		populateBattlefield(world, stressEnemies);
	})
		.after(loadBattlefieldMeshes);

	const framing = createCameraFraming(options.canvas);
	const renderer = Render({
		...options,
		clearColor: [toLinear(0.045), toLinear(0.066), toLinear(0.092)],
		spatial: EnemyIndex
	});
	const builder = createBattlefield(stressEnemies)
		.addPlugin(BrowserMouse({ target: 'canvas' }))
		.registerResource(BrowserControls)
		.registerSystem(loadBattlefieldMeshes, Startup)
		.registerSystem(seedBattlefield, Startup)
		.registerSystem(applyBrowserInput, ControlsPhase)
		.registerSystem(commitScene, SceneCommitPhase)
		.registerSystem(framing, ScenePhase)
		.registerSystem(updatePlacement, ScenePhase)
		.registerSystem(createHudUpdate(), ScenePhase)
		.registerSystem(createFaceCamera(renderer), RenderPhase)
		.addPlugin(renderer)
		.registerSystem(disposeBrowserControls, Dispose);

	return { builder, renderer, seedBattlefield };
};

export default () => createShowcase().builder;
