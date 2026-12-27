import { query, read, Time, write } from '@dark-star/ecs';
import { Animation, Mesh, Sprite2 } from '@dark-star/graphics';

import { AnimationClips, ClipLibrary } from './animation-clips.resource';

/**
 * Starts newly selected sprite and model clips on the simulation clock.
 *
 * @remarks
 * `Render()` registers this system in `RenderPhase` under `PostTick`. Select
 * clips in `Tick`. To inspect the updated playback during the same frame,
 * register the reader in `RenderPhase` and chain `.after(updateAnimations)`.
 * Transitions run outside camera culling, preserving the
 * time spent offscreen. Each entity has one animation target. If both a
 * sprite and mesh are present, the sprite takes precedence.
 *
 * The owner lookup rejects clips belonging to another asset, including a
 * previous sprite or model on the same entity. An invalid selection keeps the
 * requested ID so a later load can activate it. A repeated valid selection
 * leaves the clock and offset untouched.
 */
export const updateAnimations = query()
	.with(Animation)
	.withAny(Sprite2, Mesh)
	.select(read(Sprite2), read(Mesh), write(Animation))
	.system([read(Time), read(AnimationClips)], (rows, time, clips) => {
		const now = time.elapsedSeconds;
		const { owners } = ClipLibrary.storage(clips);

		for (const [count, sprites, meshes, animations] of rows) {
			const assets = sprites ? sprites.asset : meshes!.asset;
			const { clip, activeClip, startTime, startOffset } = animations;

			for (let row = 0; row < count; row++) {
				const requested = clip[row];
				const asset = assets[row];
				const next = asset !== 0 && owners[requested] === asset ? requested : 0;

				if (next !== activeClip[row]) {
					activeClip[row] = next;
					startTime[row] = now;
					startOffset[row] = 0;
				}
			}
		}
	})
	.parallel()
	.meta({
		name: '@dark-star/render/updateAnimations',
		displayName: 'Update Animations',
		description: 'Starts newly selected sprite and model clips on the simulation clock.'
	});
