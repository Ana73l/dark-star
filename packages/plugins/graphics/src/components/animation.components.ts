import { bool, component, f32, f64, u32 } from '@dark-star/ecs';

/**
 * Selects a clip for a {@link Sprite2} or {@link Mesh} and anchors playback to simulation time.
 *
 * @remarks
 * Assign a world-local clip ID to `clip` and set `speed` to 1 for the authored rate.
 * Set `loop` to repeat the clip. Components start zeroed, so a speed of zero
 * holds the frame at `startOffset`. A non-looping clip holds its last frame.
 *
 * The renderer maintains `activeClip` and `startTime`. When a different clip becomes
 * active, it records `Time.elapsedSeconds` and resets `startOffset` to zero. Reassigning
 * the same ID preserves playback. An unset, unloaded or incompatible clip selects
 * the base appearance. Sample time in seconds before wrapping or clamping is
 * `startOffset + (Time.elapsedSeconds - startTime) * speed`.
 */
export const Animation = component({
	clip: u32,
	activeClip: u32,
	startTime: f64,
	startOffset: f32,
	speed: f32,
	loop: bool
}).meta({
	displayName: 'Animation',
	name: '@dark-star/graphics/Animation',
	description: 'Selects a sprite or model clip and tracks its playback against simulation time.'
});

/**
 * References a joint pose supplied by an animation or procedural system.
 *
 * @remarks
 * The `pose` field is a handle to joint data in a renderer resource. The pose uses the joint
 * order of the associated mesh or model's skin. This lets several entities share one pose,
 * or lets a system bind a different pose to each entity.
 */
export const SkinPose3 = component({ pose: u32 }).meta({
	displayName: '3D Skin Pose',
	name: '@dark-star/graphics/SkinPose3',
	description: 'References externally supplied joint data for a skinned mesh or model.'
});

/**
 * References morph target weights supplied by an animation or procedural system.
 *
 * @remarks
 * The `weights` field is a handle to a weight buffer in a renderer resource. Each entry
 * supplies the influence of the corresponding morph target in the associated asset's target
 * order. The weight buffer can contain as many entries as the asset needs.
 */
export const MorphWeights3 = component({ weights: u32 }).meta({
	displayName: '3D Morph Weights',
	name: '@dark-star/graphics/MorphWeights3',
	description: 'References externally supplied morph target weights in asset order.'
});
