/** Graphics API selected when the renderer initializes. */
export const RenderBackend = {
	Auto: 0,
	WebGPU: 1,
	WebGL2: 2
} as const;
export type RenderBackend = (typeof RenderBackend)[keyof typeof RenderBackend];

/** An alternate model selected at a distance from the active camera. */
export interface ModelLodLevel {
	/** Model asset URL resolved by the world's asset manager. */
	readonly model: string;
	/** Minimum camera distance in world units at which this level is preferred. */
	readonly distance: number;
}

/** Associates a base model with progressively cheaper models for distant instances. */
export interface ModelLod {
	/** Base model URL. Entities keep the ID of this model in `Mesh.asset`. */
	readonly model: string;
	/** Alternate models ordered by strictly increasing distance. */
	readonly levels: readonly ModelLodLevel[];
}

/** Output and backend configuration for one world. */
export interface RenderOptions {
	/** Output canvas supplied by the main-world caller of the bootstrap. */
	readonly canvas?: HTMLCanvasElement;
	/** Defaults to WebGPU with a WebGL2 fallback. */
	readonly backend?: RenderBackend;
	/** Optional distance-based alternatives for registered models. */
	readonly lods?: readonly ModelLod[];
}
