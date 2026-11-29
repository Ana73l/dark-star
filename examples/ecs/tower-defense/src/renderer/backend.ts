export const INSTANCE_FIELDS = 8;

export type DrawBatch = {
	vertices: Float32Array;
	billboard: boolean;
	instances: Float32Array;
	count: number;
};

/** Draws the instance data prepared by the rendering plugin. */
export interface GraphicsBackend {
	readonly name: string;
	readonly gpuMilliseconds: number | undefined;
	draw(view: Float32Array, batches: readonly DrawBatch[]): void;
	dispose(): void;
}
