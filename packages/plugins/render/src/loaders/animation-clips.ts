import type { AssetId, AssetManager, AssetStore } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';
import { ModelClipType, SpriteClipType } from '@dark-star/graphics';

import { ClipLibrary, type AnimationClipLibrary } from '../animation/animation-clips.resource';
import { modelAnimations, type BakedClip } from '../animation/baked-bones';
import { ModelRig } from '../animation/model-rig';
import type { AnimationClip, Bounds3, ModelAsset } from '../model';
import type { SpriteFrame } from '../scene/sprite-batches';

/** @internal Horizontal UV origins for a clip, sharing one vertical origin and frame size. */
export interface SpriteSequence {
	readonly asset: AssetId;
	readonly fps: number;
	readonly duration: number;
	readonly u: Float32Array;
	readonly v: number;
}

/** @internal A named glTF clip shares the rig and keeps its own motion bounds. */
export interface ModelSequence {
	readonly asset: AssetId;
	readonly clip: AnimationClip;
	readonly rig: ModelRig;
	readonly bounds: Bounds3;
	readonly baked?: BakedClip;
}

/**
 * @internal
 *
 * Resolves sheet coordinates and imported names once per load.
 *
 * @remarks
 * The asset manager retains each base asset while its clips are loaded. Only
 * successful publications update the lookup arrays. An absent imported track
 * leaves its handle inactive so the model keeps its authored pose.
 */
export const registerAnimationClips = (
	assets: AssetManager,
	library: AnimationClipLibrary,
	sprites: AssetStore<SpriteFrame>,
	models: AssetStore<ModelAsset>
) => {
	const spriteClips: (SpriteSequence | undefined)[] = [];

	assets.addLoader(SpriteClipType, {
		load: ({ x, y, stride, frames, fps }, { asset }): SpriteSequence => {
			const frame = sprites.get(asset);
			assert(frame, 'Missing base sprite for animation');

			const { width, height } = frame.texture.image;
			const right = x + (frames - 1) * stride + Math.round(frame.du * width);
			const bottom = y + Math.round(frame.dv * height);
			assert(right <= width && bottom <= height, 'Sprite clip exceeds texture dimensions');

			const u = new Float32Array(frames);
			for (let i = 0; i < frames; i++) {
				u[i] = (x + i * stride) / width;
			}

			return { asset, u, v: y / height, fps, duration: frames / fps };
		},
		onChange: (id, sequence) => {
			ClipLibrary.set(library, id, sequence?.asset ?? 0, sequence?.duration ?? 0);
			spriteClips[id] = sequence;
		}
	});

	const modelClips = assets.addLoader(ModelClipType, {
		load: ({ name }, { asset }): ModelSequence | undefined => {
			const model = models.get(asset);
			const clip = model?.clips.find((candidate) => candidate.name === name);

			if (!model || !clip) {
				return undefined;
			}

			const rig = ModelRig.forModel(model);
			const baked = modelAnimations.get(model)?.clips.get(clip);

			return { asset, clip, rig, baked, bounds: baked?.bounds ?? rig.bounds(clip) };
		},
		onChange: (id, sequence) => {
			ClipLibrary.set(
				library,
				id,
				sequence?.asset ?? 0,
				sequence?.clip.duration ?? 0,
				sequence?.baked
			);
		}
	});

	return { spriteClips, modelClips };
};
