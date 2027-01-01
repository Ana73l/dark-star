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
- **Mouse** – Scroll to zoom, then drag to pan or hold the pointer at any edge of the game window. Edge scrolling also works over the top and bottom HUD bars.

**Pause** freezes combat, movement and the wave countdown while the camera remains available.

Open **Menu** to change the graphics backend, toggle shadows, see frame timings or switch between the campaign and stress test. Changing the backend or map starts a new match.

Switching tabs or windows suspends the game. When the game regains focus, it resumes from where it left off. If **Pause** was already active, the match stays paused until you choose **Resume**.

## Animated waves

The [Ironwood map](src/terrain/ironwood.ts) combines [modular terrain](assets/terrain) and [scenery](src/terrain/scenery.ts) with a 12-unit construction grid. Each road tile spans five cells on a side. Three lanes fit within the middle cell, leaving the grass beside the road available for cannons. The [route](src/terrain/campaign-terrain.ts) determines which tiles turn, which cells the road occupies and how enemies climb the bridge. Groves reserve the central nine cells of their tiles.

The [campaign](src/config/campaign.ts) uses every creature in the [roster](src/config/creatures.ts) once. The wave banner announces the next creature during the countdown. After the first five waves, the standard formation grows by four enemies per wave and gains health, speed and spawn rate.

Every tenth wave brings a single boss down the center lane. Watch the red bar beneath its name to track its remaining health.

| Wave | Boss |
| --- | --- |
| 10 | Skull Orc |
| 20 | Yeti |
| 30 | Skull Ghost |
| 40 | Demon |
| 50 | Dragon Evolved |

Each boss is 3.5 times the usual size and moves at the speed of the wave it replaces. It carries 75% of the formation’s combined health and pays the full formation’s bounty when defeated. A boss that reaches the stronghold costs one point of base health, just like any other enemy.

Each [enemy model](assets/enemies) includes its walking, running or flying animation. The scale, placement and materials are adjusted for the battlefield.

The game registers the roster at startup and loads only the first formation. Each later wave loads its models and movement clips while the countdown runs. If the countdown finishes first, the player can still build, upgrade and move the camera until the formation is ready. If a load fails, **Retry download** keeps the current match intact.

Each enemy starts at a random point in its clip, so even enemies spawned on the same tick move independently. These offsets only affect the poses. The wave still controls movement speed, health and rewards.

Each wave supplies a repeating `creatures` list. For example, `[Creature.Orc, Creature.Orc, Creature.Demon]` sends two orcs followed by a demon, even when a tick spawns only one enemy. Flying creatures follow the same road and targeting rules as ground units.

## Cannon impacts

Once combat applies damage, the [effects system](src/scene/effects.system.ts) reads the hit positions and spawns a flash, two smoke puffs and four sparks for each nearby hit. It batches each layer across the hits in an event page, so the particles can appear even if the enemy has already died.

Each world creates its [impact emitter](src/scene/impact-emitter.resource.ts) once and reuses its spawn callbacks for every burst. The emitter checks the last rendered view with extra room for drifting smoke and camera movement. Distant battles still deal damage and award gold without spawning particles across the entire map.

The [prefabs](src/prefabs/impact.prefab.ts) use [textures](assets/vfx) on a shared quad that faces the camera. `Kinematics3` moves the smoke and applies gravity to the sparks, while the effects system changes each particle’s size and opacity over its lifetime.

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

The [browser entry](src/browser/main.ts) reads the [launch options](src/browser/game-options.ts), builds the world and mounts the [HUD](src/ui/hud.tsx) inside a `WorldProvider`. The browser loop owns `world.tick()`. After each successful tick, `@dark-star/solid` publishes the committed changes to the components that read them. Disposing the world unmounts the HUD and releases its subscriptions and shortcuts.

- The [status bar](src/ui/status-bar/status-bar.tsx) combines the [wave banner](src/ui/status-bar/wave-banner.tsx) and [resource counters](src/ui/status-bar/resource-counters.tsx). Only the enemy count is needed, so `useCount` avoids copying the IDs of a whole formation.
- The [command panel](src/ui/commands/command-panel.tsx) connects the [minimap](src/ui/commands/minimap.tsx), [selection panel](src/ui/commands/selection-panel.tsx) and [command buttons](src/ui/commands/command-buttons.tsx). The portrait and upgrade preview follow the [same selected tower](src/ui/commands/use-tower-selection.ts) through `useComponent`.
- The [overlays](src/ui/overlays) handle the game menu, performance readout and match results. The [match state](src/ui/use-match.ts) keeps the banner and result screen in sync, including when a wave download fails.

To trace an upgrade, start with the [U shortcut](src/ui/commands/use-command-shortcuts.ts). It calls the same handler as the Upgrade button, which sends the selected tower ID through `useEmit(UpgradeRequested)`. The [upgrade system](src/building/upgrade-tower.system.ts) checks that the tower is still selected, has another level and fits the current budget. When the tick commits, the new rank updates the portrait, stats and next upgrade price together.

The [HUD stylesheet](src/ui/hud.css) lays out the canvas between the two panels. Shared colors and controls live in [the theme](src/ui/theme.css), while each feature keeps its responsive styles beside its components. The panels and buttons use nine-slice borders so their corners keep their shape as the HUD resizes.

The [selection panel](src/ui/commands/selection-panel.tsx) plays a 16-frame [portrait](assets/ui) of the castle or selected cannon so the model can turn without a second camera. With reduced motion enabled, the first frame stays visible.

## ECS structure

Start with [the prefabs](src/prefabs) to see which components make up each game entity. In [enemy.prefab.ts](src/prefabs/enemy.prefab.ts), `BossPrefab` extends `EnemyPrefab` with a `Boss` tag and a uniform `Scale3`. Both variants expose the same `enemyFields` to the [opening formation](src/battlefield.ts) and the [wave system](src/enemy-ai/spawn-wave.system.ts), so they share movement, targeting, damage and rewards.

The battlefield uses a right-handed coordinate system with **+Y up**. Build columns run along +X and rows extend along −Z. Roads, towers and enemies share the XZ ground plane, with elevation stored in `Position3.y`. Enemy models and cannon barrels face local +Z, so yaw turns them around Y and positive pitch raises their noses.

- [Battlefield](src/battlefield.plugin.ts) initializes the match singletons. After the models load, [seedBattlefield](src/battlefield.ts) creates the camera, terrain, defenses and opening formation before workers receive their first snapshot.
- [Building](src/building/building.plugin.ts) validates placement, selects cannons by grid cell, and applies upgrades. For grid purchases it creates the tower directly in the registry so the cell can record its permanent entity ID before the next request. Each tower has a base and turret connected by `ChildOf`. The turret follows its base with `withChanged(Position3)`, which skips pages of stationary bases.
- [Path following](src/enemy-ai/follow-path.system.ts) steers enemies and queues `ReachedGoal` when they finish the last segment. The scene commit publishes the tag for the next tick, so the game can resolve arrivals without scanning every enemy a second time.
- [Enemy targeting](src/combat/enemy-index.ts) uses one `PackedGrid3` from `@dark-star/spatial` for turrets and projectiles. After movement, the index reads enemy centers directly from `Position3`. Each enemy carries the `Point3` tag, so both range checks and projectile hits measure the full 3D distance to its center.
- [Combat](src/combat/combat.plugin.ts) positions, aims, and rotates turrets before firing from the barrel tip. Projectile hits publish contact data for damage and impact effects. Kills publish rewards for the economy system.
- [The asset loader](src/scene/battlefield-assets.ts) preloads the opening formation and the selected map’s models through `@dark-star/assets`. It groups static scenery by model and spawns each group in a single batch. Both maps share the cannon models and meadow tiles. In the stress test, props switch to a simplified model when their projected diameter falls to 24 pixels or less. The `CreatureModels` resource holds each world’s model and clip IDs. Both spawn paths copy those IDs into `Mesh.asset` and `Animation.clip` on the enemy. The `BattlefieldMeshes` singleton holds IDs for terrain, defenses, projectiles and effects.
- [Camera controls](src/scene/camera.system.ts) steer an `OrbitCamera3` with Y up. The [camera prefab](src/prefabs/camera.prefab.ts) combines the orbit and lens with the game’s controls. The controls update the orbit and zoom directly while `@dark-star/render` derives the camera transform. [Placement](src/building/select-placement.system.ts) uses `CameraProjection3` to intersect a pointer ray with the XZ plane at the height of the platform or turret.
- [Browser controls](src/browser/input.ts) merge the `@dark-star/input` mouse and touch streams in capture order. [Touch gestures](src/browser/touch.ts) translate taps, drags and pinches into the same camera and placement actions used by the mouse.

## Credits

| Assets | Creator or source |
| --- | --- |
| [Animated enemies](assets/enemies) | Quaternius, [Ultimate Monsters](https://quaternius.com/packs/ultimatemonsters.html) via [Poly Pizza](https://poly.pizza/bundle/x-5oyGWAmOB6) and [TK Games](https://tkgames.cz/en/asset-knihovna/balik/quaternius-ultimatemonsters/) |
| [Buildings](assets/buildings), portal and [cannon base](assets/towers/cannon-base.glb) | Quaternius, [Ultimate Fantasy RTS](https://quaternius.com/packs/ultimatefantasyrts.html) and [Arch](https://poly.pizza/m/QwWdOcNIMh) |
| [Terrain tiles, bridge and mountain](assets/terrain) | Kay Lousberg, [KayKit Medieval Builder Pack](https://kaylousberg.itch.io/kaykit-medieval-builder-pack) |
| [Trees, shrubs, grass and rocks](assets/props) | Kay Lousberg, [KayKit Forest Nature Pack](https://kaylousberg.itch.io/kaykit-forest) |
| [Cannon turrets](assets/towers) and [building portraits](assets/ui) | Dark Star. The portraits use the in-game models. |
| [HUD panels, buttons, command slots, portrait frame, toggle and bars](assets/ui/mallowfen) | Mallowfen, [Slate & Gold RPG HUD Kit](https://mallowfen.itch.io/slate-gold-rpg-hud-kit) (CC0) |
| [Boss health bar](assets/ui/classic-dark-fantasy) | Amompharetus, [Classic Dark Fantasy RPG UI Kit](https://amompharetus.itch.io/classic-dark-fantasy-rpg-ui-kit) (CC0 graphics) |
| [Arrow and targeting cursors](assets/ui/cursors) | Kenney, [Cursor Pack](https://kenney.nl/assets/cursor-pack) (CC0) |
| [HUD fonts](assets/ui/fonts) | The [Cinzel](https://github.com/NDISCOVER/Cinzel) and [Alegreya](https://github.com/huertatipografica/Alegreya) project authors, via Fontsource ([SIL Open Font License 1.1](src/ui/fonts.css)) |
| [Projectiles, flashes, smoke and sparks](assets/vfx) | Kenney, [Smoke Particles](https://kenney.nl/assets/smoke-particles) |
| Health, compass, minimap trees and menu controls | Kenney, [Board Game Icons](https://kenney.nl/assets/board-game-icons), [Cartography Pack](https://kenney.nl/assets/cartography-pack), [Medieval RTS](https://kenney.nl/assets/medieval-rts) and [Game Icons](https://kenney.nl/assets/game-icons) |
| Crest, build, upgrade, gold and enemy icons | SVG Repo, [Shield with Crown](https://www.svgrepo.com/svg/73359/shield-with-crown), [Cannon 2](https://www.svgrepo.com/svg/477711/cannon-2), [Hammer Silhouette](https://www.svgrepo.com/svg/131444/hammer-silhouette), [Gold Coins](https://www.svgrepo.com/svg/447660/gold-coins) and [Swords Crossed](https://www.svgrepo.com/svg/535675/swords-crossed) |
