import { Time, entityLookup, query, read, resource, write, type EntityId } from '@dark-star/ecs';
import { Animation } from '@dark-star/graphics';
import { AnimationClips, updateAnimations, type RenderPlugin } from '@dark-star/render';
import { Scale3 } from '@dark-star/transforms3';

import { Enemy } from '../combat/enemy.tag';
import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { MoveSpeed } from '../movement/move-speed.component';
import { STRIDE_SPEED } from '../prefabs/enemy.prefab';

/** Per-world playback state. Only reinforcements need an individual lookup. */
export const CreaturePlayback = resource(
	() => ({ first: true, running: true, pending: new Array<EntityId>() }),
	{ mainThreadOnly: true }
);

/** Remember new enemies until the renderer has activated their clips and reset their offsets. */
export const queueCreaturePlayback = query()
	.with(Enemy)
	.added(Animation, [write(CreaturePlayback)], (id, animation, state) => {
		if (!state.first && animation.clip !== 0) {
			state.pending.push(id);
		}
	});

const animationsById = entityLookup(write(Animation));

/**
 * Start every enemy at an independent point in its movement cycle. Process
 * the opening formation in batches, then visit only newly spawned enemies.
 *
 * The world clock keeps advancing during a pause so the player can move the
 * camera. Pause at the start of the tick, when movement stops. On resume,
 * restart the clock from that pose so the first step advances both position
 * and animation. Ordinary frames need no pass over the army.
 */
export const createCreaturePlayback = (renderer: RenderPlugin) =>
	query()
		.with(Enemy, Animation)
		.withAny(MoveSpeed, Scale3)
		.select(write(Animation), read(MoveSpeed), read(Scale3))
		.system(
			[read(Time), read(MatchState), read(AnimationClips), write(CreaturePlayback), animationsById],
			(rows, time, match, clips, state, lookup) => {
				const { pending } = state;
				for (let i = 0, count = pending.length; i < count; i++) {
					const animation = lookup.get(pending[i], Animation);
					if (animation) {
						animation.startOffset = Math.random() * clips.duration(animation.activeClip);
					}
				}
				pending.length = 0;

				const running = simulating(match);
				if (!state.first && running === state.running) {
					return;
				}

				const tickStart = time.elapsedSeconds - time.deltaSeconds;
				for (const [count, animations, speeds, scales] of rows) {
					if (!speeds) {
						continue;
					}
					for (let row = 0; row < count; row++) {
						if (state.first) {
							animations.startOffset[row] = Math.random() * clips.duration(animations.activeClip[row]);
						} else if (running) {
							animations.startTime[row] = tickStart;
						} else {
							const age = Math.max(0, tickStart - animations.startTime[row]);
							const duration = clips.duration(animations.activeClip[row]);
							const offset = animations.startOffset[row] + age * animations.speed[row];
							animations.startOffset[row] = duration > 0 ? offset % duration : 0;
						}
						// A bigger model covers more ground in one stride at the same road speed.
						const stride = STRIDE_SPEED * (scales?.x[row] ?? 1);
						animations.speed[row] = running ? speeds.value[row] / stride : 0;
					}
				}
				state.first = false;
				state.running = running;
			}
		)
		.forceOnMainThread()
		.after(updateAnimations)
		.before(renderer.prepare);
