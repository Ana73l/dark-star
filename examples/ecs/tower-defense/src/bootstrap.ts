import { createWorld } from '@dark-star/ecs';
import { Transforms3 } from '@dark-star/transforms3';

import { CorePlugin } from './core/core.plugin';
import { CombatPlugin } from './combat/combat.plugin';
import { EconomyPlugin } from './economy/economy.plugin';
import { EnemyAiPlugin } from './enemy-ai/enemy-ai.plugin';
import { BuildingPlugin } from './building/building.plugin';
import { MovementPlugin } from './movement/movement.plugin';
import { ProjectilesPlugin } from './projectiles/projectiles.plugin';
import { RendererPlugin } from './renderer/renderer.plugin';

import { BattlefieldPlugin } from './battlefield.plugin';

/** Creates the builder shared by the main thread and ECS workers. */
export default () =>
    createWorld()
        .useThreads(4, import.meta.url)
        .addPlugin(CorePlugin)
        .addPlugin(Transforms3)
        .addPlugin(MovementPlugin)
        .addPlugin(CombatPlugin)
        .addPlugin(ProjectilesPlugin)
        .addPlugin(EnemyAiPlugin)
        .addPlugin(BuildingPlugin)
        .addPlugin(EconomyPlugin)
        .addPlugin(RendererPlugin)
        .addPlugin(BattlefieldPlugin);
