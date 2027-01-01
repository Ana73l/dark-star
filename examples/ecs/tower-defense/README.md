# Tower defense

The campaign starts with **525 gold** and **20 seconds** to prepare. The 50 waves start automatically, with **12 seconds** between waves to build or upgrade. Later waves bring more enemies with more health and speed. Enemies enter at the west gate, follow the switchbacks, and damage the east stronghold if they get through.

## Play

From the repository root, with dependencies installed, run:

```sh
pnpm run build
pnpm --filter @dark-star/tower-defense run dev
```

Open [the battlefield](http://127.0.0.1:4174) and choose **Cannon** or press **B**. Click or tap a green cell to place a cannon for 75 gold. A cannon inside a bend can cover more than one stretch of road.

Choose **Cancel** or press **Esc** to leave build mode. Select a cannon to compare its current stats with the next level, then choose **Upgrade** or press **U**. Upgrades cost 120 and 190 gold and improve damage, range and firing rate. Kills pay for reinforcements. Build and upgrade between waves or during an assault.

Ironwood opens with the whole route in view. Select a point on the minimap to look closer without placing a cannon. The camera keeps a fixed angle so the road and construction grid stay aligned as you move. Choose **Reset view** or press **M** to see the whole map again.

- **Touch** – Spread two fingers to zoom in, pinch to zoom out and drag to pan. Tap a cannon to select it or a green cell to build.
- **Mouse** – Scroll to zoom, then drag or move the pointer to a screen edge to pan.

**Pause** freezes combat, movement and the wave countdown while the camera remains available.

Open **Menu** to change the graphics backend, toggle shadows, see frame timings or switch between the campaign and stress test. Changing the backend or map starts a new match.

Switching tabs or windows suspends the game. When the game regains focus, it resumes from where it left off. If **Pause** was already active, the match stays paused until you choose **Resume**.

## Animated waves

The [Ironwood map](src/terrain/ironwood.ts) combines [modular terrain and scenery](assets/README.md) with a 12-unit construction grid. Each road tile spans five cells on a side. Three lanes fit within the middle cell, leaving the grass beside the road available for cannons. The [route](src/terrain/campaign-terrain.ts) determines which tiles turn, which cells the road occupies and how enemies climb the bridge. Groves reserve the central nine cells of their tiles.

The campaign plays one wave per entry in the [creature roster](src/config/creatures.ts), from Green Blob to Dragon Evolved. The wave label identifies the next creature during the countdown. The first five waves have individual settings. After that, each wave adds four more enemies and increases their health, speed and spawn rate.

The [local models](assets/enemies) come from [Quaternius’s Ultimate Monsters pack](https://quaternius.com/packs/ultimatemonsters.html) under [CC0](https://creativecommons.org/publicdomain/zero/1.0/), via [Poly Pizza](https://poly.pizza/bundle/x-5oyGWAmOB6) and [TK Games](https://tkgames.cz/en/asset-knihovna/balik/quaternius-ultimatemonsters/). Each GLB contains the walking, running or flying clip for its creature, with the scale, placement and materials adjusted for the battlefield.

The game registers the roster at startup and loads only the first formation. Each later wave loads its models and movement clips while the countdown runs. If the countdown finishes first, the player can still build, upgrade and move the camera until the formation is ready. If a load fails, **Retry download** keeps the current match intact.

Each enemy starts at a random point in its clip, so even enemies spawned on the same tick move independently. These offsets only affect the poses. The wave still controls movement speed, health and rewards.

Each wave supplies a repeating `creatures` list. For example, `[Creature.Orc, Creature.Orc, Creature.Demon]` sends two orcs followed by a demon, even when a tick spawns only one enemy. Flying creatures follow the same road and targeting rules as ground units.

## Graphics and stress testing

Use the **Graphics** menu to choose WebGL2 or WebGPU. Both backends use `@dark-star/render` and share the enemy spatial index with targeting and projectile hits. The [model descriptors](src/scene/creature-models.resource.ts) bake bone animation and generate lower-detail meshes at load time. The renderer switches detail at 45, 90, 190 and 560 world units from the camera. Even the farthest level uses the animated model, so **Overview** can be much more demanding than a sector view.

- [200,000 enemies with WebGL2](http://127.0.0.1:4174/?mode=stress&renderer=webgl2&profile=1)
- [200,000 enemies with WebGPU](http://127.0.0.1:4174/?mode=stress&renderer=webgpu&profile=1)

The stress test starts with 200,000 enemies closing in on a single castle. Two [winding roads](src/enemy-ai/path-data.ts) lead from each corner of the 4,096 × 3,072-unit map to separate gates across the moat. Each road carries 36 lanes. Enemies that breach any of the eight gates damage the same stronghold, and reinforcements keep coming even when its health reaches zero.

The opening view looks down on the **South gate**. Choose **Stronghold** in the **Sector** menu to see the whole castle, or **Overview** to trace the routes from all four corners. Tap or click the map to inspect a bend, then select a blue pad to build a cannon. The [defenses](src/config/stress.ts) include 128 fixed cannons and 576 build pads spread along both banks of the roads.

The stress map allows free rotation. Drag with one finger or the mouse to orbit. Drag with two fingers or hold Shift while dragging the mouse to pan.

Choose **Northwest gate** to watch reinforcements arrive or **Roadside** for a close look at the five creatures. The [playback system](src/scene/creature-playback.system.ts) gives every enemy a random starting pose, including reinforcements. It processes the opening formation in batches and then randomizes only new arrivals. Pausing freezes the creatures while the camera remains free to move.

Toggle **Shadows** during play to compare the same view with and without shadows from scenery and cannons. Shadows start off in the stress test and on in the campaign. Use `shadows=on` or `shadows=off` in the URL to override the default. Enemies stay out of the shadow pass in both modes.

Compare sector and overview timing at the same resolution. The HUD separates simulation time from the elapsed time for visibility, instance packing, and draw submission, including waits for workers. The `profile` option adds asynchronous GPU render timing when available. Use `enemies=20000` for a smaller stress population.

## Build a different match

The [browser entry](src/browser/main.ts) chooses a [battlefield preset](src/config/battlefield.ts) once, before building the world. [Campaign](src/config/campaign.ts) and [stress test](src/config/stress.ts) use the same plugins, systems and phases. A preset supplies the terrain, camera views, starting resources, construction sites and waves. Its `camera` settings control the pan bounds, rotation, edge scrolling and zoom limits. Omit `maxZoom` to fit the map to the screen. A preset with an `overview` can switch between map navigation and tower placement at its configured zoom threshold.

For a short practice round, keep the campaign map and give the player five seconds to prepare for ten enemies. In the browser entry, pass `preset: practice` to `createShowcase` and keep the existing control bindings and frame loop.

```ts
import type { BattlefieldPreset } from '../config/battlefield';
import { campaign } from '../config/campaign';

const practice: BattlefieldPreset = {
	...campaign,
	name: 'Practice',
	startingGold: 900,
	waves: [{ ...campaign.waves[0], delay: 5, count: 10 }]
};
```

[BattlefieldPlugin](src/battlefield.plugin.ts) makes the preset available through the read-only [Battlefield resource](src/config/battlefield.resource.ts) on the main thread. Each world keeps its own gold, base health, match phase and [wave progress](src/enemy-ai/wave-state.component.ts) in singletons, so playing a round leaves the preset ready to reuse.

- **Waves** start after `delay` seconds and spawn `rate` enemies per second across consecutive lanes beginning at `firstPath`. The [wave system](src/enemy-ai/spawn-wave.system.ts) waits for the last enemy to leave before starting the next countdown. Set `count: Infinity` for continuous reinforcements. The `initialEnemies` formation starts on the road in addition to the first wave's spawn count.
- **Construction** uses the preset's optional `buildArea` for a grid, `pads` for individual sites and `towers` for existing defenses. The [tower prefab](src/prefabs/tower.prefab.ts) gains a `TowerLevel` component for grid purchases. The upgrade system checks for that component on the selected turret.
- **Movement** runs on workers. Each worker builds the same [path table](src/enemy-ai/path-data.ts) at startup. The lane ID on each enemy selects a path directly, while the waypoint and speed determine where it moves next.

## World lifecycle

The browser and workers share the same [bootstrap](src/bootstrap.ts). The game groups systems into [phases](src/phases.ts) so systems that share data run in the right order. Independent work can overlap across phase boundaries.

| Phase | What happens |
| --- | --- |
| `Startup` | Load the selected models, then create the terrain, camera and campaign overlays or stress formations. |
| `PreTick` | After `InputPhase` publishes mouse and touch events, `ControlsPhase` combines them with camera commands in capture order and handles pause, selection, construction and upgrades. |
| `Tick` | Enemies follow their paths and kinematics updates positions. `SpatialPhase` rebuilds the enemy index for `CombatPhase`. Rewards, impact effects and base damage run after `applyDamage` so enemies killed at the gate award gold without damaging the base. |
| `PostTick` | `SceneCommitPhase` publishes queued gameplay changes. `ScenePhase` updates camera framing and placement overlays. In `RenderPhase`, billboards face the updated camera before the renderer extracts instances. |
| `Dispose` | Disconnect the resize observer and remove the browser listeners that drive input and animation frames. |

Phase boundaries leave structural changes queued. [`commitScene`](src/scene/scene.system.ts) calls `world.sync.commit()` explicitly so a projectile fired this tick appears in the same frame. Systems that spawn or remove entities during gameplay can rely on this commit without adding a dependency to `commitScene`.

The game splits path following and movement across workers because they touch every moving enemy. Turret updates, damage and rewards usually process much smaller batches. Running those systems on the main thread avoids a worker round trip for a handful of hits or an empty event stream.

The [browser entry](src/browser/main.ts) drives `world.tick(deltaSeconds)` from animation frames and reports timings after each tick finishes. The bootstrap configures four ECS workers per world. Vite emits the packaged ECS worker as a static asset. To deploy the example, run `pnpm --filter @dark-star/tower-defense run build` and serve `dist/` with the cross-origin isolation headers from [vite.config.mjs](vite.config.mjs).

## Solid HUD

After `builder.build()` resolves, the [browser entry](src/browser/main.ts) mounts the [HUD](src/ui/hud.tsx) inside a `WorldProvider` from `@dark-star/solid`. The provider publishes committed snapshots after each successful tick. The game loop still owns `world.tick()` and unmounts the HUD when the world is disposed.

- `useSingleton` tracks gold, stronghold health and wave progress. `useCount` counts enemies without copying the IDs of an entire formation.
- The [command panel](src/ui/command-panel.tsx) follows the selected tower ID with `useComponent`. Its buttons send build and upgrade requests through `useEmit`, so the gameplay systems still validate gold and apply purchases.
- The [minimap](src/ui/minimap.tsx) draws the preset’s routes and tracks the active camera. Map clicks join the same input sequence as mouse and touch gestures.

The selection panel shows a [3D capture](assets/README.md#selection-portraits) of the stronghold or the cannon at its current level. Each portrait turns once when it appears. The [HUD artwork](assets/README.md#hud-artwork) uses CC0 icons from SVG Repo and Kenney.

## ECS structure

Start with [the prefabs](src/prefabs) to see which components make up each game entity. Each `.prefab.ts` file groups a composition with the fields its spawner initializes. For example, both the [opening formation](src/battlefield.ts) and the [wave system](src/enemy-ai/spawn-wave.system.ts) use `EnemyPrefab` and `enemyFields` from [enemy.prefab.ts](src/prefabs/enemy.prefab.ts).

The battlefield uses a right-handed coordinate system with **+Y up**. Build columns run along +X and rows extend along −Z. Roads, towers and enemies share the XZ ground plane, with elevation stored in `Position3.y`. Enemy models and cannon barrels face local +Z, so yaw turns them around Y and positive pitch raises their noses.

- [Battlefield](src/battlefield.plugin.ts) initializes the match singletons. After the models load, [seedBattlefield](src/battlefield.ts) creates the camera, terrain, defenses and opening formation before workers receive their first snapshot.
- [Building](src/building/building.plugin.ts) validates placement, selects cannons by grid cell, and applies upgrades. For grid purchases it creates the tower directly in the registry so the cell can record its permanent entity ID before the next request. Each tower has a base and turret connected by `ChildOf`. The turret follows its base with `withChanged(Position3)`, which skips pages of stationary bases.
- [Path following](src/enemy-ai/follow-path.system.ts) steers enemies and queues `ReachedGoal` when they finish the last segment. The scene commit publishes the tag for the next tick, so the game can resolve arrivals without scanning every enemy a second time.
- [Enemy targeting](src/combat/enemy-index.ts) uses one `PackedGrid3` from `@dark-star/spatial` for turrets and projectiles. After movement, the index reads enemy centers directly from `Position3`. Each enemy carries the `Point3` tag, so both range checks and projectile hits measure the full 3D distance to its center.
- [Combat](src/combat/combat.plugin.ts) positions, aims, and rotates turrets before firing from the barrel tip. Projectile hits publish contact data for damage and impact effects. Kills publish rewards for the economy system.
- [The asset loader](src/scene/battlefield-assets.ts) preloads the opening formation and the selected map’s models through `@dark-star/assets`. It groups static scenery by model and spawns each group in a single batch. Both maps share the cannon models and meadow tiles. In the stress test, props switch to a simplified model when their projected diameter falls to 24 pixels or less. The `CreatureModels` resource holds each world’s model and clip IDs. Both spawn paths copy those IDs into `Mesh.asset` and `Animation.clip` on the enemy. The `BattlefieldMeshes` singleton holds IDs for terrain, defenses, projectiles and effects.
- [Camera controls](src/scene/camera.system.ts) steer an `OrbitCamera3` with Y up. The [camera prefab](src/prefabs/camera.prefab.ts) combines the orbit and lens with the game’s controls. The controls update the orbit and zoom directly while `@dark-star/render` derives the camera transform. [Placement](src/building/select-placement.system.ts) uses `CameraProjection3` to intersect a pointer ray with the XZ plane at the height of the platform or turret.
- [Browser controls](src/browser/input.ts) merge the `@dark-star/input` mouse and touch streams in capture order. [Touch gestures](src/browser/touch.ts) translate taps, drags and pinches into the same camera and placement actions used by the mouse.
