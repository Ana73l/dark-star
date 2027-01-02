import type { AssetId, AssetStore } from '@dark-star/assets';
import { assert } from '@dark-star/ecs';
import type { ParticleEffectAsset, ParticleLayer } from '@dark-star/graphics';

import type { SpriteSequence } from '../loaders/animation-clips';
import {
	IndexFormat,
	modelBytes,
	VERTEX_FLOATS,
	type ModelAsset,
	type TextureAsset
} from '../model';
import { visitPrimitives } from '../model-traversal';
import type { SpriteFrame } from '../scene/sprite-batches';

/**
 * @internal
 *
 * Number of floats in a mesh particle vertex after baking its rest pose.
 */
export const PARTICLE_VERTEX_FLOATS = 9;
export const PARTICLE_VERTEX_BYTES = PARTICLE_VERTEX_FLOATS * Float32Array.BYTES_PER_ELEMENT;
export const PARTICLE_UV_OFFSET = 3 * Float32Array.BYTES_PER_ELEMENT;
export const PARTICLE_COLOR_OFFSET = 5 * Float32Array.BYTES_PER_ELEMENT;

// Source offsets count floats in the original model vertex.
const UV_OFFSET = 6;
const COLOR_OFFSET = 10;

/**
 * @internal
 *
 * Describes a single draw within a particle layer.
 *
 * @remarks
 * A sprite uses a generated quad and may reference a flipbook sequence. Each primitive of a
 * mesh supplies its own vertex data and optional index buffer. All surfaces in a layer share
 * the same particle records.
 */
export interface ParticleSurface {
	readonly texture?: TextureAsset;
	readonly sprite?: SpriteFrame;
	readonly clip?: SpriteSequence;
	readonly vertices?: Float32Array<ArrayBuffer>;
	readonly indices?: Uint32Array<ArrayBuffer>;
}

/**
 * @internal
 *
 * Holds the resolved surfaces, simulation requirements and culling radius of one layer.
 *
 * @remarks
 * Constant acceleration can be evaluated from the launch record and age alone. Drag,
 * turbulence and attraction require the previous position or velocity, so their programs
 * retain simulation state between updates.
 */
export interface ParticleProgram {
	readonly layer: ParticleLayer;
	readonly surfaces: readonly ParticleSurface[];
	readonly stateful: boolean;
	readonly radius: number;
	readonly oriented: boolean;
}

/**
 * @internal
 *
 * Groups the programs and shared emission schedule for one loaded effect.
 *
 * @remarks
 * When the asset releases its dependencies, the runtime discards the remaining pages that
 * reference those surfaces.
 */
export interface ParticleEffect {
	readonly period: number;
	readonly distance: boolean;
	readonly programs: readonly ParticleProgram[];
	released: boolean;
}

/**
 * Bakes each primitive into the particle vertex layout once when its effect loads.
 *
 * @remarks
 * The node transform places vertices in model space. The base color texture selects the UV
 * set, while the material factor multiplies any vertex colors.
 */
const meshSurfaces = (model: ModelAsset): ParticleSurface[] => {
	const surfaces: ParticleSurface[] = [];
	visitPrimitives(model, (primitive, m) => {
		const material = model.materials[model.materialSlots[primitive.materialSlot]];
		const binding = material.baseColorTexture;
		const uv = UV_OFFSET + (binding?.texCoord ?? 0) * 2;
		const bytes = modelBytes(model, primitive.vertices);
		const src = new Float32Array(
			bytes.buffer,
			bytes.byteOffset,
			bytes.byteLength / Float32Array.BYTES_PER_ELEMENT
		);
		const vertices = new Float32Array(primitive.vertexCount * PARTICLE_VERTEX_FLOATS);

		for (let i = 0, k = 0, length = src.length; i < length; i += VERTEX_FLOATS) {
			const x = src[i];
			const y = src[i + 1];
			const z = src[i + 2];
			vertices[k++] = m[0] * x + m[4] * y + m[8] * z + m[12];
			vertices[k++] = m[1] * x + m[5] * y + m[9] * z + m[13];
			vertices[k++] = m[2] * x + m[6] * y + m[10] * z + m[14];
			vertices[k++] = src[i + uv];
			vertices[k++] = src[i + uv + 1];

			for (let c = 0; c < 4; c++) {
				vertices[k++] =
					material.baseColor[c] *
					(primitive.hasVertexColors === false ? 1 : src[i + COLOR_OFFSET + c]);
			}
		}

		let indices: Uint32Array<ArrayBuffer> | undefined;

		if (primitive.indices) {
			const data = modelBytes(model, primitive.indices.data);
			const Index =
				primitive.indices.format === IndexFormat.Uint16 ? Uint16Array : Uint32Array;
			indices = new Uint32Array(
				new Index(data.buffer, data.byteOffset, primitive.indices.count)
			);
		}

		surfaces.push({ vertices, indices, texture: binding && model.textures[binding.texture] });
	});

	return surfaces;
};

/**
 * @internal
 *
 * Resolves each visual and computes the simulation requirements shared by its emitters.
 *
 * @remarks
 * The radius accounts for the spawn volume, travel over the maximum lifetime, velocity stretch
 * and the largest visual extent. This lets the renderer reject whole pages without reading
 * individual particle positions back from the GPU.
 */
export const prepareEffect = (
	asset: ParticleEffectAsset,
	sprites: AssetStore<SpriteFrame>,
	clips: readonly (SpriteSequence | undefined)[],
	models: AssetStore<ModelAsset>
): ParticleEffect => {
	const programs = asset.layers.map((layer, index) => {
		const id: AssetId = asset.visuals[index];
		const clip = clips[id];
		const sprite = sprites.get(clip?.asset ?? id);
		let surfaces: ParticleSurface[];
		let extent: number;

		if (sprite) {
			surfaces = [{ texture: sprite.texture, sprite, clip }];
			extent = Math.hypot(
				Math.max(sprite.pivotX, 1 - sprite.pivotX),
				(Math.max(sprite.pivotY, 1 - sprite.pivotY) * sprite.height) / sprite.width
			);
		} else {
			const model = models.get(id);
			assert(model, 'Unresolved particle visual');
			surfaces = meshSurfaces(model);

			const { min, max } = model.bounds;
			extent = Math.hypot(...max.map((v, i) => Math.max(Math.abs(min[i]), Math.abs(v))));
		}

		const size =
			Math.max(...layer.size.map((key) => key.value)) *
			layer.sizeRange.max *
			layer.sizeScale.max;
		const life = layer.lifetime.max;
		const velocity = Math.hypot(
			...layer.velocity.map((v) => Math.max(Math.abs(v.min), Math.abs(v.max)))
		);
		const speed = Math.max(Math.abs(layer.speed.min), Math.abs(layer.speed.max));
		const force =
			Math.hypot(...layer.acceleration) +
			Math.sqrt(3) * Math.abs(layer.turbulence.strength) +
			Math.abs(layer.attractor.strength) / (2 * layer.attractor.softening);
		const { x, y, z } = layer.shape;
		const travelSpeed = velocity + speed + force * life;
		const stretch = sprite ? layer.stretch * Math.max(sprite.pivotY, 1 - sprite.pivotY) : 0;
		const radius = Math.hypot(x, y, z) + travelSpeed * (life + stretch) + size * extent;
		const stateful = !!(layer.drag || layer.turbulence.strength || layer.attractor.strength);

		return {
			layer,
			surfaces,
			stateful,
			radius,
			oriented: !!(layer.alignment || layer.stretch)
		};
	});

	return {
		programs,
		period: asset.period,
		distance: asset.layers.some((layer) => layer.perDistance),
		released: false
	};
};
