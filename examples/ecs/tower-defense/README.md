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

## Graphics and stress testing

Use the **Graphics** menu to choose WebGL2 or WebGPU. Both use the same camera, culling, geometry, and instance data.

- [200,000 enemies with WebGL2](http://127.0.0.1:4174/?mode=stress&renderer=webgl2&profile=1)
- [200,000 enemies with WebGPU](http://127.0.0.1:4174/?mode=stress&renderer=webgpu&profile=1)

The stress preset starts with formations on 288 lanes across the 4,096 × 3,072-unit map and seeded towers and blue build pads on the high ground. Compare sector and overview timing at the same resolution. The HUD reports tick time and CPU render preparation and submission. The `profile` option adds asynchronous GPU render timing when available. Use `enemies=20000` for a smaller stress population.

## ECS structure

- [Battlefield](src/battlefield.plugin.ts) registers the match defaults. The [browser entry](src/browser/main.ts) sets up the scene and seeds the stress preset with `world.execute()`. The wave system owns the campaign countdown and dispatches enemies along the lower road.
- [Building](src/building/building.plugin.ts) validates placement, selects cannons by grid cell, and applies upgrades. Each tower has a base and turret connected by `ChildOf`.
- [Enemy targeting](src/combat/enemy-index.ts) uses one `PackedGrid3` from `@dark-star/spatial` for turrets and projectiles. After movement, the index reads enemy centers directly from `Position3`. Each enemy carries the `Point3` tag, so both range checks and projectile hits measure the full 3D distance to its center.
- [Combat](src/combat/combat.plugin.ts) positions, aims, and rotates turrets before firing from the barrel tip. Projectile hits publish contact data for damage and impact effects. Kills publish rewards for the economy system.
- [Rendering](src/renderer/renderer.plugin.ts) owns mesh, material, and camera components. The controller consumes camera input, and the presentation callback batches the committed ECS scene once per display frame. The browser supplies the canvas, input, and frame timing.
- [Browser controls](src/browser/input.ts) read the `@dark-star/input` mouse stream and translate it into camera and placement actions. HUD buttons and menus queue game commands for the next input update.

The browser and workers share the same [bootstrap](src/bootstrap.ts), which configures four ECS workers per world. Vite emits the packaged ECS worker as a static asset. To deploy the example, run `pnpm --filter @dark-star/tower-defense run build` and serve `dist/` with the cross-origin isolation headers from [vite.config.mjs](vite.config.mjs).
