import { AssetsPlugin } from '@dark-star/assets/ecs';
import { Dispose, Startup, createWorld } from '@dark-star/ecs';
import { Geometry3 } from '@dark-star/geometry3';
import { Graphics } from '@dark-star/graphics';
import { BrowserMouse, BrowserTouch } from '@dark-star/input';
import { Kinematics3 } from '@dark-star/kinematics3';
import { Render, RenderPhase, ShadowSettings3, type RenderOptions } from '@dark-star/render';
import { Spatial3 } from '@dark-star/spatial';
import { Transforms3 } from '@dark-star/transforms3';

import { applyBrowserInput, BrowserControls, disposeBrowserControls } from './browser/input';
import { BuildingPlugin } from './building/building.plugin';
import { CombatPlugin } from './combat/combat.plugin';
import { EnemyIndex } from './combat/enemy-index';
import type { BattlefieldPreset } from './config/battlefield';
import { campaign } from './config/campaign';
import { CorePlugin } from './core/core.plugin';
import { EconomyPlugin } from './economy/economy.plugin';
import { EnemyAiPlugin } from './enemy-ai/enemy-ai.plugin';
import { ProjectilesPlugin } from './projectiles/projectiles.plugin';
import { loadBattlefieldMeshes, loadWaveModels } from './scene/battlefield-assets';
import { toLinear } from './scene/color';
import { CreaturePlayback, createCreaturePlayback, queueCreaturePlayback } from './scene/creature-playback.system';
import { pauseImpacts } from './scene/effects.system';
import { updatePlacement } from './scene/overlay.system';
import { PresentationPlugin } from './scene/presentation.plugin';
import { commitScene, createCameraFraming, createFaceCamera } from './scene/scene.system';

import { seedBattlefield } from './battlefield';
import { BattlefieldPlugin } from './battlefield.plugin';
import { ControlsPhase, SceneCommitPhase, ScenePhase } from './phases';

/** Configures the gameplay systems and shared presentation components. */
export const createBattlefield = (preset: BattlefieldPreset = campaign) =>
	createWorld()
		.useThreads(4, import.meta.url)
		.addPlugin(BattlefieldPlugin(preset))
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
		.addPlugin(PresentationPlugin);

/**
 * Loads models and seeds the scene on main before the first worker snapshot.
 * Workers register the same descriptors for every preset. Only the main world
 * needs the canvas and the selected battlefield resource.
 */
export const createShowcase = (
	{ preset = campaign, ...options }: Pick<RenderOptions, 'canvas' | 'backend' | 'profile'> & {
		preset?: BattlefieldPreset;
	} = {}
) => {
	const framing = createCameraFraming(options.canvas);
	const renderer = Render({
		...options,
		clearColor: [toLinear(0.045), toLinear(0.066), toLinear(0.092)],
		spatial: EnemyIndex
	});
	const builder = createBattlefield(preset)
		.addPlugin(BrowserMouse({ target: 'canvas' }))
		.addPlugin(BrowserTouch({ target: 'canvas' }))
		.registerResource(BrowserControls)
		.registerResource(CreaturePlayback)
		.registerSystem(queueCreaturePlayback)
		.registerSystem(loadBattlefieldMeshes, Startup)
		.registerSystem(seedBattlefield, Startup)
		.registerSystem(applyBrowserInput, ControlsPhase)
		.registerSystem(commitScene, SceneCommitPhase)
		.registerSystem(loadWaveModels, ScenePhase)
		.registerSystem(framing, ScenePhase)
		.registerSystem(pauseImpacts, ScenePhase)
		.registerSystem(updatePlacement, ScenePhase)
		.registerSystem(createFaceCamera(renderer), RenderPhase)
		.registerSystem(createCreaturePlayback(renderer), RenderPhase)
		.addPlugin(renderer)
		.registerComponent(ShadowSettings3, preset.shadows)
		.registerSystem(disposeBrowserControls, Dispose);

	return { builder, renderer };
};

export default () => createShowcase().builder;
