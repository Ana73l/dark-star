/** Draws compatible meshes with individual vertex and instance offsets. */
export interface InstancedMultiDraw {
	multiDrawArraysInstancedBaseInstanceWEBGL(
		mode: number,
		firsts: Int32Array,
		firstsOffset: number,
		counts: Int32Array,
		countsOffset: number,
		instances: Int32Array,
		instancesOffset: number,
		baseInstances: Uint32Array,
		baseInstancesOffset: number,
		drawCount: number
	): void;
	multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL(
		mode: number,
		counts: Int32Array,
		countsOffset: number,
		type: number,
		offsets: Int32Array,
		offsetsOffset: number,
		instances: Int32Array,
		instancesOffset: number,
		baseVertices: Int32Array,
		baseVerticesOffset: number,
		baseInstances: Uint32Array,
		baseInstancesOffset: number,
		drawCount: number
	): void;
}

export class DrawCommands {
	public readonly counts: Int32Array;
	public readonly indexOffsets: Int32Array;
	public readonly instances: Int32Array;
	public readonly baseVertices: Int32Array;
	public readonly baseInstances: Uint32Array;

	public constructor(public readonly length: number) {
		this.counts = new Int32Array(length);
		this.indexOffsets = new Int32Array(length);
		this.instances = new Int32Array(length);
		this.baseVertices = new Int32Array(length);
		this.baseInstances = new Uint32Array(length);
	}

	public draw(
		gl: WebGL2RenderingContext,
		extension: InstancedMultiDraw,
		indexType?: number
	): void {
		const { counts, indexOffsets, instances, baseVertices, baseInstances, length } = this;
		if (indexType === undefined) {
			extension.multiDrawArraysInstancedBaseInstanceWEBGL(
				gl.TRIANGLES,
				baseVertices,
				0,
				counts,
				0,
				instances,
				0,
				baseInstances,
				0,
				length
			);
		} else {
			extension.multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL(
				gl.TRIANGLES,
				counts,
				0,
				indexType,
				indexOffsets,
				0,
				instances,
				0,
				baseVertices,
				0,
				baseInstances,
				0,
				length
			);
		}
	}
}
