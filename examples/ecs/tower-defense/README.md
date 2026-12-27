# Tower defense

The campaign starts with **525 gold** and **20 seconds** to prepare. Five waves start automatically, with **12 seconds** between waves to build or upgrade. Later waves bring more enemies with more health and speed. Enemies enter at the west gate, follow the switchbacks, and damage the east stronghold if they get through.

## Play

From the repository root, with dependencies installed, run:

```sh
pnpm run build
pnpm --filter @dark-star/tower-defense run dev
```

Open [the battlefield](http://127.0.0.1:4174) and choose **Build cannon**. Click a green cell to place a cannon for 75 gold. A cannon inside a bend can cover more than one stretch of road.

Turn off build mode and click an existing cannon to see its stats and upgrade it. Upgrades cost 120 and 190 gold and improve damage, range, and firing rate. Kills pay for reinforcements. Build and upgrade between waves or during an assault.

Move the mouse to a screen edge to pan in that direction. Drag to orbit, Shift-drag to pan manually, and scroll to zoom. Choose a sector or click a spot in **Overview** to inspect it. **Pause** freezes combat, movement, and wave progression while the camera and presentation continue.

Switching tabs or windows suspends the game. When the game regains focus, it resumes from where it left off. If **Pause** was already active, the match stays paused until you choose **Resume**.

## Graphics and stress testing

Use the **Graphics** menu to choose WebGL2 or WebGPU. Both backends use `@dark-star/render` and share the enemy spatial index with targeting and projectile hits. The renderer tests each camera's frustum and switches enemies to a two-triangle silhouette at 285 units from the camera.

- [200,000 enemies with WebGL2](http://127.0.0.1:4174/?mode=stress&renderer=webgl2&profile=1)
- [200,000 enemies with WebGPU](http://127.0.0.1:4174/?mode=stress&renderer=webgpu&profile=1)

The stress preset starts with formations on 288 lanes across the 4,096 × 3,072-unit map and seeded towers and blue build pads on the high ground. Compare sector and overview timing at the same resolution. The HUD separates simulation time from the elapsed time for visibility, instance packing, and draw submission, including waits for workers. The `profile` option adds asynchronous GPU render timing when available. Use `enemies=20000` for a smaller stress population.

## World lifecycle

The browser and workers share the same [bootstrap](src/bootstrap.ts). The game groups systems into [phases](src/phases.ts) so systems that share data run in the right order. Independent work can overlap across phase boundaries.

| Phase | What happens |
| --- | --- |
| `Startup` | Load the selected models, then create the terrain, camera and campaign overlays or stress formations. The browser binds the controls and paints the HUD before the first tick. |
| `PreTick` | After `InputPhase` publishes mouse events, `ControlsPhase` combines them with HUD commands in capture order and handles pause, selection, construction and upgrades. |
| `Tick` | Enemies follow their paths and kinematics updates positions. `SpatialPhase` rebuilds the enemy index for `CombatPhase`. Rewards, impact effects and base damage run after `applyDamage` so enemies killed at the gate award gold without damaging the base. |
| `PostTick` | `SceneCommitPhase` publishes queued gameplay changes. `ScenePhase` updates camera framing, placement overlays and the HUD. In `RenderPhase`, billboards face the updated camera before the renderer extracts instances. |
| `Dispose` | Disconnect the resize observer and remove the browser listeners that drive input and animation frames. |

Phase boundaries leave structural changes queued. [`commitScene`](src/scene/scene.system.ts) calls `world.sync.commit()` explicitly so a projectile fired this tick appears in the same frame. Systems that spawn or remove entities during gameplay can rely on this commit without adding a dependency to `commitScene`.

The game splits path following and movement across workers because they touch every moving enemy. Turret updates, damage and rewards usually process much smaller batches. Running those systems on the main thread avoids a worker round trip for a handful of hits or an empty event stream.

The [browser entry](src/browser/main.ts) drives `world.tick(deltaSeconds)` from animation frames and reports timings after each tick finishes. The bootstrap configures four ECS workers per world. Vite emits the packaged ECS worker as a static asset. To deploy the example, run `pnpm --filter @dark-star/tower-defense run build` and serve `dist/` with the cross-origin isolation headers from [vite.config.mjs](vite.config.mjs).

## ECS structure

The battlefield uses a right-handed coordinate system with **+Y up**. Build columns run along +X and rows extend along −Z. Roads, towers and enemies share the XZ ground plane, with elevation stored in `Position3.y`. Enemy models and cannon barrels face local +Z, so yaw turns them around Y and positive pitch raises their noses.

- [Battlefield](src/battlefield.plugin.ts) sets the starting gold, stronghold health and wave configuration for the selected mode. The wave system owns the campaign countdown and dispatches enemies along the lower road.
- [Building](src/building/building.plugin.ts) validates placement, selects cannons by grid cell, and applies upgrades. Each tower has a base and turret connected by `ChildOf`. The turret follows its base with `withChanged(Position3)`, which skips pages of stationary bases.
- [Path following](src/enemy-ai/follow-path.system.ts) steers enemies and queues `ReachedGoal` when they finish the last segment. The scene commit publishes the tag for the next tick, so the game can resolve arrivals without scanning every enemy a second time.
- [Enemy targeting](src/combat/enemy-index.ts) uses one `PackedGrid3` from `@dark-star/spatial` for turrets and projectiles. After movement, the index reads enemy centers directly from `Position3`. Each enemy carries the `Point3` tag, so both range checks and projectile hits measure the full 3D distance to its center.
- [Combat](src/combat/combat.plugin.ts) positions, aims, and rotates turrets before firing from the barrel tip. Projectile hits publish contact data for damage and impact effects. Kills publish rewards for the economy system.
- [The asset loader](src/scene/battlefield-assets.ts) builds procedural models with `@dark-star/graphics` and loads them through `@dark-star/assets`. A singleton shares the world's model IDs with the systems that spawn enemies, projectiles, and effects.
- [Camera controls](src/scene/camera.system.ts) steer an `OrbitCamera3` with Y up. The game sets sector and zoom limits while `@dark-star/render` derives the camera transform. [Placement](src/building/select-placement.system.ts) uses `CameraProjection3` to intersect a pointer ray with the XZ plane at the height of the platform or turret.
- [Browser controls](src/browser/input.ts) read the `@dark-star/input` mouse stream and translate it into camera and placement actions. HUD buttons and menus queue game commands for the next input update.
