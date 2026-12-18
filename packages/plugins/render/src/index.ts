/**
 * @packageDocumentation
 *
 * Native model loading and instanced rendering for Dark Star ECS.
 */
export { Assets, AssetsPlugin } from '@dark-star/assets/ecs';
export {
	ActiveCamera,
	CameraViewport,
	DirectionalLight3,
	Light3,
	Mesh,
	OrthographicCamera3,
	PerspectiveCamera3,
	RenderLayers,
	Tint
} from '@dark-star/render-components';
export { Position3, Rotation3, Scale3 } from '@dark-star/transforms3';

export { GltfLoader } from './loaders/gltf/gltf-loader';
export { AlphaMode, AnimationChannel, BlockFormat, IndexFormat, Interpolation } from './model';
export type {
	AnimationClip,
	AnimationTrack,
	BlockImage,
	Bounds3,
	BufferSpan,
	MaterialAsset,
	ModelAsset,
	ModelMesh,
	ModelNode,
	ModelPrimitive,
	MorphTarget,
	SkinAsset,
	TextureAsset,
	TextureBinding,
	TextureImage
} from './model';
export { RenderBackend } from './render-options';
export type { ModelLod, ModelLodLevel, RenderOptions } from './render-options';
export { Render } from './render.plugin';
