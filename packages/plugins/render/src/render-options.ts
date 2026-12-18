/** Graphics API selected when the renderer initializes. */
export const RenderBackend = {
	Auto: 0,
	WebGPU: 1,
	WebGL2: 2
} as const;
export type RenderBackend = (typeof RenderBackend)[keyof typeof RenderBackend];

/** An alternate model selected at a distance from the active camera. */
export type ModelLodLevel = {
	/** Model asset URL resolved by the world's asset manager. */
	readonly model: string;
} & (
	| {
			/** Minimum camera distance in world units at which this level is preferred. */
			readonly distance: number;
			readonly maxProjectedDiameter?: never;
	  }
	| {
			/** Maximum estimated diameter of the base model in framebuffer pixels. */
			readonly maxProjectedDiameter: number;
			readonly distance?: never;
	  }
);

/** Associates a base model with progressively cheaper models for distant instances. */
export interface ModelLod {
	/** Base model URL. Entities keep the ID of this model in `Mesh.asset`. */
	readonly model: string;
	/** Alternate models ordered by increasing distance or decreasing projected diameter. */
	readonly levels: readonly ModelLodLevel[];
}

/** Output and backend configuration for one world. */
export interface RenderOptions {
	/** Output canvas supplied by the main-world caller of the bootstrap. */
	readonly canvas?: HTMLCanvasElement;
	/** Defaults to WebGPU with a WebGL2 fallback. */
	readonly backend?: RenderBackend;
	/** Opts into WebGL2 multi-draw when the browser exposes instanced base offsets. */
	readonly webglMultiDraw?: boolean;
	/** Groups opaque batches into coarse front-to-back depth ranges. */
	readonly opaqueDepthOrder?: boolean;
	/** Tests opaque batches against depth from a large occluder in a full-canvas WebGPU view. */
	readonly webgpuOcclusion?: boolean;
	/** Optional distance- or projected-size-based alternatives for registered models. */
	readonly lods?: readonly ModelLod[];
}
