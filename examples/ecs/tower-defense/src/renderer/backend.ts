export const INSTANCE_ROTATION_OFFSET = 3;
export const INSTANCE_TINT_OFFSET = INSTANCE_ROTATION_OFFSET + 4;
export const INSTANCE_FIELDS = INSTANCE_TINT_OFFSET + 3;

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
