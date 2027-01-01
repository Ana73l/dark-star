/**
 * @packageDocumentation
 *
 * Native asset loading and instanced rendering of sprites and models for Dark Star ECS.
 */
export { AnimationClips, type AnimationClipLibrary } from './animation/animation-clips.resource';
export { updateAnimations } from './animation/update-animations.system';
export { CameraProjection3 } from './camera/camera-projection3';
export { updateCameras } from './camera/update-cameras.system';
export { GltfLoader } from './loaders/gltf/gltf-loader';
export { MeshSpatialSource } from './mesh-spatial-source';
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
export { Render, type RenderPlugin, type RenderStats } from './render.plugin';
export { RenderPhase } from './render.phase';
export { ShadowFilter, ShadowQuality, ShadowSettings3 } from './shadow-settings3.singleton';
export * from './particles/settings';
