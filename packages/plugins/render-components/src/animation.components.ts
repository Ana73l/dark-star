import { bool, component, f32, f64, u32 } from '@dark-star/ecs';

/**
 * Selects an animation clip and anchors its playback to a shared clock.
 *
 * @remarks
 * The `clip` field references an asset with tracks for sprite frames, model nodes, or skeletal
 * poses. `startTime` is the clock time in seconds at which `startOffset` applies. `startOffset`
 * is a time within the clip, in seconds. `speed` scales elapsed time, with `1` for the authored
 * rate and `0` to hold the anchored pose. `loop` selects repeating playback. A non-looping clip
 * holds its endpoint when playback reaches it.
 *
 * Sample time before wrapping or clamping is `startOffset + (time - startTime) * speed`.
 * Use the same clock when setting `startTime` and sampling the clip.
 */
export const AnimationPlayback = component({
	clip: u32,
	startTime: f64,
	startOffset: f32,
	speed: f32,
	loop: bool
}).meta({
	displayName: 'Animation Playback',
	name: '@dark-star/render-components/AnimationPlayback',
	description: 'Stores a clip handle, clock anchor, time offset, speed, and loop mode.'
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
	name: '@dark-star/render-components/SkinPose3',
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
	name: '@dark-star/render-components/MorphWeights3',
	description: 'References externally supplied morph target weights in asset order.'
});
