import { createWorld } from '@dark-star/ecs';
import { Geometry3 } from '@dark-star/geometry3';
import { BrowserMouse } from '@dark-star/input';
import { Kinematics3 } from '@dark-star/kinematics3';
import { Spatial3 } from '@dark-star/spatial';
import { Transforms3 } from '@dark-star/transforms3';

import { CorePlugin } from './core/core.plugin';
import { CombatPlugin } from './combat/combat.plugin';
import { EnemyIndex } from './combat/enemy-index';
import { EconomyPlugin } from './economy/economy.plugin';
import { EnemyAiPlugin } from './enemy-ai/enemy-ai.plugin';
import { BuildingPlugin } from './building/building.plugin';
import { ProjectilesPlugin } from './projectiles/projectiles.plugin';
import { RendererPlugin } from './renderer/renderer.plugin';

import { BattlefieldPlugin } from './battlefield.plugin';
import { applyBrowserInput, BrowserControls } from './browser/input';

/** Configures the battlefield simulation and renderer. */
export const createBattlefield = () =>
	createWorld()
		.useThreads(4, import.meta.url)
		.addPlugin(CorePlugin)
		.addPlugin(Transforms3)
		.addPlugin(Kinematics3)
		.addPlugin(Geometry3)
		.addPlugin(Spatial3([EnemyIndex]))
		.addPlugin(CombatPlugin)
		.addPlugin(ProjectilesPlugin)
		.addPlugin(EnemyAiPlugin)
		.addPlugin(BuildingPlugin)
		.addPlugin(EconomyPlugin)
		.addPlugin(RendererPlugin)
		.addPlugin(BattlefieldPlugin);

/** Creates the builder shared by the main thread and ECS workers. */
export default () => createBattlefield()
	.addPlugin(BrowserMouse({ target: 'canvas' }))
	.registerResource(BrowserControls)
	.registerSystem(applyBrowserInput);
