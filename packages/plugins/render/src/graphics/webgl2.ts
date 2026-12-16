import { assert } from '@dark-star/ecs';

import {
	IndexFormat,
	modelBytes,
	VERTEX_FLOATS,
	type ModelAsset,
	type ModelPrimitive,
	type TextureAsset
} from '../model';
import {
	ColorTextureSlot,
	FLOAT32_BYTES,
	FRAME_CLEAR_COLOR,
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	VIEW_FLOATS,
	type Frame,
	type GraphicsBackend,
	type InstanceStream,
	type ModelBatch,
	type PreparedPrimitive
} from './frame';
import { glFragment, glScreenFragment, glScreenVertex, glVertex } from './shaders';

interface GlGeometry {
	readonly vao: WebGLVertexArrayObject;
	readonly vertices: WebGLBuffer;
	readonly indices?: WebGLBuffer;
	row: number;
}

interface GlPrimitive {
	readonly geometry: GlGeometry;
	readonly uniform: WebGLBuffer;
	readonly textures: readonly GlTexture[];
	readonly prepared: PreparedPrimitive;
}

interface GlTexture {
	readonly texture: WebGLTexture;
	readonly sampler: WebGLSampler;
}

interface GlModel {
	readonly instances: WebGLBuffer;
	capacity: number;
	attributeOffset: number;
	readonly primitives: GlPrimitive[];
	readonly geometries: Map<ModelPrimitive, GlGeometry>;
	readonly textures: Map<TextureAsset, (GlTexture | undefined)[]>;
}

const compile = (gl: WebGL2RenderingContext, type: number, source: string): WebGLShader => {
	const shader = gl.createShader(type);
	assert(shader, 'Could not allocate a WebGL shader');
	gl.shaderSource(shader, source);
	gl.compileShader(shader);

	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		const error = gl.getShaderInfoLog(shader);
		gl.deleteShader(shader);
		assert(false, error ?? 'Could not compile a WebGL shader');
	}

	return shader;
};

const link = (gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram => {
	const vs = compile(gl, gl.VERTEX_SHADER, vertex);

	try {
		const fs = compile(gl, gl.FRAGMENT_SHADER, fragment);

		try {
			const program = gl.createProgram();
			assert(program, 'Could not allocate a WebGL program');
			gl.attachShader(program, vs);
			gl.attachShader(program, fs);
			gl.linkProgram(program);

			if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
				const error = gl.getProgramInfoLog(program);
				gl.deleteProgram(program);
				assert(false, error ?? 'Could not link a WebGL program');
			}

			return program;
		} finally {
			gl.deleteShader(fs);
		}
	} finally {
		gl.deleteShader(vs);
	}
};

const meshAttributes = [
	[3, 0],
	[3, 3],
	[2, 6],
	[2, 8],
	[4, 10]
] as const;
const instanceAttributes = [
	[4, 0],
	[3, 4],
	[4, 7]
] as const;
const textureNames = ['baseMap', 'metalMap', 'normalMap', 'occlusionMap', 'emissiveMap'];

class WebGlBackend implements GraphicsBackend {
	readonly #models = new Map<ModelBatch, GlModel>();
	readonly #program: WebGLProgram;
	readonly #screen: WebGLProgram;
	readonly #view: WebGLBuffer;
	readonly #framebuffer: WebGLFramebuffer;
	readonly #color: WebGLTexture;
	readonly #depth: WebGLRenderbuffer;
	readonly #fallback: GlTexture;
	readonly #boundTextures: (GlTexture | undefined)[] = new Array(textureNames.length);
	#viewRevision = -1;
	#width = 0;
	#height = 0;

	public constructor(public readonly gl: WebGL2RenderingContext) {
		this.#program = link(gl, glVertex, glFragment);
		this.#screen = link(gl, glScreenVertex, glScreenFragment);
		this.#view = this.#buffer();
		const framebuffer = gl.createFramebuffer();
		const color = gl.createTexture();
		const depth = gl.createRenderbuffer();
		assert(framebuffer && color && depth, 'Could not allocate WebGL render targets');
		this.#framebuffer = framebuffer;
		this.#color = color;
		this.#depth = depth;
		this.#fallback = this.#createTexture();

		gl.useProgram(this.#program);
		gl.uniformBlockBinding(this.#program, gl.getUniformBlockIndex(this.#program, 'View'), 0);
		gl.uniformBlockBinding(this.#program, gl.getUniformBlockIndex(this.#program, 'Draw'), 1);

		for (let i = 0; i < textureNames.length; i++) {
			gl.uniform1i(gl.getUniformLocation(this.#program, textureNames[i]), i);
		}

		gl.bindBuffer(gl.UNIFORM_BUFFER, this.#view);
		gl.bufferData(gl.UNIFORM_BUFFER, VIEW_FLOATS * FLOAT32_BYTES, gl.DYNAMIC_DRAW);
		gl.useProgram(this.#screen);
		gl.uniform1i(gl.getUniformLocation(this.#screen, 'sceneColor'), 0);
		gl.disable(gl.CULL_FACE);
	}

	public draw(frame: Frame): void {
		const gl = this.gl;

		if (gl.isContextLost()) {
			return;
		}

		this.#resize(frame.width, frame.height);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
		gl.viewport(0, 0, frame.width, frame.height);
		gl.enable(gl.DEPTH_TEST);
		gl.depthMask(true);
		gl.disable(gl.BLEND);
		const { r, g, b, a } = FRAME_CLEAR_COLOR;
		gl.clearColor(r, g, b, a);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
		gl.useProgram(this.#program);

		if (this.#viewRevision !== frame.viewRevision) {
			gl.bindBuffer(gl.UNIFORM_BUFFER, this.#view);
			gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frame.view);
			this.#viewRevision = frame.viewRevision;
		}

		gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.#view);
		this.#boundTextures.fill(undefined);

		for (const batch of frame.batches) {
			const model = this.#model(batch);
			this.#uploadInstances(model, batch);

			for (const primitive of model.primitives) {
				if (!primitive.prepared.blend) {
					this.#drawPrimitive(model, primitive, 0, batch.count);
				}
			}
		}

		if (frame.transparent.length > 0) {
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
			gl.depthMask(false);

			for (const draw of frame.transparent) {
				const model = this.#models.get(draw.batch)!;
				this.#drawPrimitive(model, model.primitives[draw.primitive], draw.row, 1);
			}

			gl.depthMask(true);
			gl.disable(gl.BLEND);
		}

		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.bindVertexArray(null);
		gl.disable(gl.DEPTH_TEST);
		gl.useProgram(this.#screen);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindSampler(0, null);
		gl.bindTexture(gl.TEXTURE_2D, this.#color);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	}

	public release(batch: ModelBatch): void {
		const model = this.#models.get(batch);

		if (model === undefined) {
			return;
		}

		this.#models.delete(batch);
		const gl = this.gl;

		for (const primitive of model.primitives) {
			gl.deleteBuffer(primitive.uniform);
		}

		for (const geometry of model.geometries.values()) {
			gl.deleteVertexArray(geometry.vao);
			gl.deleteBuffer(geometry.vertices);

			if (geometry.indices) {
				gl.deleteBuffer(geometry.indices);
			}
		}

		for (const variants of model.textures.values()) {
			for (const entry of variants) {
				if (entry) {
					gl.deleteTexture(entry.texture);
					gl.deleteSampler(entry.sampler);
				}
			}
		}

		gl.deleteBuffer(model.instances);
	}

	public [Symbol.dispose](): void {
		for (const batch of this.#models.keys()) {
			this.release(batch);
		}

		const gl = this.gl;
		gl.deleteFramebuffer(this.#framebuffer);
		gl.deleteRenderbuffer(this.#depth);
		gl.deleteTexture(this.#color);
		gl.deleteTexture(this.#fallback.texture);
		gl.deleteSampler(this.#fallback.sampler);
		gl.deleteBuffer(this.#view);
		gl.deleteProgram(this.#program);
		gl.deleteProgram(this.#screen);
	}

	#buffer(): WebGLBuffer {
		const buffer = this.gl.createBuffer();
		assert(buffer, 'Could not allocate a WebGL buffer');

		return buffer;
	}

	#uploadInstances(target: GlModel, batch: ModelBatch): void {
		const gl = this.gl;
		const attributeOffset = batch.positions.data.byteLength;
		const capacity = attributeOffset + batch.attributes.data.byteLength;
		const grow = target.capacity < capacity;

		if (
			grow ||
			batch.positions.start < batch.positions.end ||
			batch.attributes.start < batch.attributes.end
		) {
			gl.bindBuffer(gl.ARRAY_BUFFER, target.instances);

			if (grow) {
				gl.bufferData(gl.ARRAY_BUFFER, capacity, gl.DYNAMIC_DRAW);
				target.capacity = capacity;
				target.attributeOffset = attributeOffset;

				for (const geometry of target.geometries.values()) {
					geometry.row = -1;
				}
			}

			this.#writeInstances(batch.positions, 0, batch.count * INSTANCE_POSITION_FLOATS, grow);
			this.#writeInstances(
				batch.attributes,
				attributeOffset,
				batch.count * INSTANCE_ATTRIBUTE_FLOATS,
				grow
			);
		}
	}

	#writeInstances(source: InstanceStream, base: number, count: number, full: boolean): void {
		const start = full ? 0 : source.start;
		const end = full ? count : Math.min(source.end, count);

		if (start < end) {
			const gl = this.gl;
			gl.bufferSubData(
				gl.ARRAY_BUFFER,
				base + start * FLOAT32_BYTES,
				source.data,
				start,
				end - start
			);
		}

		source.start = Infinity;
		source.end = 0;
	}

	#resize(width: number, height: number): void {
		if (width === this.#width && height === this.#height) {
			return;
		}

		const gl = this.gl;
		gl.bindTexture(gl.TEXTURE_2D, this.#color);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA8,
			width,
			height,
			0,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			null
		);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.bindRenderbuffer(gl.RENDERBUFFER, this.#depth);
		gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
		gl.framebufferTexture2D(
			gl.FRAMEBUFFER,
			gl.COLOR_ATTACHMENT0,
			gl.TEXTURE_2D,
			this.#color,
			0
		);
		gl.framebufferRenderbuffer(
			gl.FRAMEBUFFER,
			gl.DEPTH_ATTACHMENT,
			gl.RENDERBUFFER,
			this.#depth
		);
		assert(
			gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE,
			'Incomplete WebGL framebuffer'
		);
		this.#width = width;
		this.#height = height;
	}

	#createTexture(source?: TextureAsset, srgb = false): GlTexture {
		const gl = this.gl;
		const texture = gl.createTexture();
		const sampler = gl.createSampler();
		assert(texture && sampler, 'Could not allocate a WebGL texture');
		this.#boundTextures.fill(undefined);
		gl.bindTexture(gl.TEXTURE_2D, texture);

		if (source) {
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8,
				gl.RGBA,
				gl.UNSIGNED_BYTE,
				source.image
			);
		} else {
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				gl.RGBA8,
				1,
				1,
				0,
				gl.RGBA,
				gl.UNSIGNED_BYTE,
				new Uint8Array([255, 255, 255, 255])
			);
		}

		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, source?.wrapS ?? gl.CLAMP_TO_EDGE);
		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, source?.wrapT ?? gl.CLAMP_TO_EDGE);
		gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, source?.magFilter ?? gl.LINEAR);
		const filter = source?.minFilter;
		const useNearest =
			filter === gl.NEAREST ||
			filter === gl.NEAREST_MIPMAP_NEAREST ||
			filter === gl.NEAREST_MIPMAP_LINEAR;
		gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, useNearest ? gl.NEAREST : gl.LINEAR);

		return { texture, sampler };
	}

	#texture(model: GlModel, source: TextureAsset | undefined, srgb: boolean): GlTexture {
		if (!source) {
			return this.#fallback;
		}

		let variants = model.textures.get(source);

		if (variants === undefined) {
			variants = [];
			model.textures.set(source, variants);
		}

		const index = Number(srgb);

		return (variants[index] ??= this.#createTexture(source, srgb));
	}

	#geometry(model: GlModel, asset: ModelAsset, source: ModelPrimitive): GlGeometry {
		const existing = model.geometries.get(source);

		if (existing) {
			return existing;
		}

		const gl = this.gl;
		const vao = gl.createVertexArray();
		const vertices = gl.createBuffer();
		const indices = source.indices ? gl.createBuffer() : null;

		if (!vao || !vertices || (source.indices && !indices)) {
			gl.deleteVertexArray(vao);
			gl.deleteBuffer(vertices);
			gl.deleteBuffer(indices);
			assert(false, 'Could not allocate WebGL geometry');
		}

		const geometry = { vao, vertices, indices: indices ?? undefined, row: -1 };
		model.geometries.set(source, geometry);
		gl.bindVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
		gl.bufferData(gl.ARRAY_BUFFER, modelBytes(asset, source.vertices), gl.STATIC_DRAW);

		for (let i = 0; i < meshAttributes.length; i++) {
			const [size, offset] = meshAttributes[i];
			gl.enableVertexAttribArray(i);
			gl.vertexAttribPointer(
				i,
				size,
				gl.FLOAT,
				false,
				VERTEX_FLOATS * FLOAT32_BYTES,
				offset * FLOAT32_BYTES
			);
		}

		if (indices && source.indices) {
			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
			gl.bufferData(
				gl.ELEMENT_ARRAY_BUFFER,
				modelBytes(asset, source.indices.data),
				gl.STATIC_DRAW
			);
		}

		return geometry;
	}

	#model(batch: ModelBatch): GlModel {
		const existing = this.#models.get(batch);

		if (existing) {
			return existing;
		}

		const gl = this.gl;
		const model: GlModel = {
			instances: this.#buffer(),
			capacity: 0,
			attributeOffset: 0,
			primitives: [],
			geometries: new Map(),
			textures: new Map()
		};
		this.#models.set(batch, model);

		try {
			for (const prepared of batch.primitives) {
				const geometry = this.#geometry(model, batch.model, prepared.geometry);
				const textures = prepared.textures.map((entry, slot) =>
					this.#texture(
						model,
						entry,
						slot === ColorTextureSlot.BaseColor || slot === ColorTextureSlot.Emissive
					)
				);
				const uniform = this.#buffer();
				model.primitives.push({ prepared, geometry, uniform, textures });
				gl.bindBuffer(gl.UNIFORM_BUFFER, uniform);
				gl.bufferData(gl.UNIFORM_BUFFER, prepared.uniforms, gl.STATIC_DRAW);
			}
		} catch (error) {
			this.release(batch);

			throw error;
		}

		return model;
	}

	#drawPrimitive(model: GlModel, primitive: GlPrimitive, row: number, count: number): void {
		const gl = this.gl;
		const { vao } = primitive.geometry;
		gl.bindVertexArray(vao);

		if (primitive.geometry.row !== row) {
			const positionLocation = meshAttributes.length;
			gl.bindBuffer(gl.ARRAY_BUFFER, model.instances);
			gl.enableVertexAttribArray(positionLocation);
			gl.vertexAttribPointer(
				positionLocation,
				INSTANCE_POSITION_FLOATS,
				gl.FLOAT,
				false,
				INSTANCE_POSITION_FLOATS * FLOAT32_BYTES,
				row * INSTANCE_POSITION_FLOATS * FLOAT32_BYTES
			);
			gl.vertexAttribDivisor(positionLocation, 1);

			for (let i = 0; i < instanceAttributes.length; i++) {
				const [size, offset] = instanceAttributes[i];
				const location = i + positionLocation + 1;
				gl.enableVertexAttribArray(location);
				gl.vertexAttribPointer(
					location,
					size,
					gl.FLOAT,
					false,
					INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES,
					model.attributeOffset +
						(row * INSTANCE_ATTRIBUTE_FLOATS + offset) * FLOAT32_BYTES
				);
				gl.vertexAttribDivisor(location, 1);
			}

			primitive.geometry.row = row;
		}

		gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, primitive.uniform);

		for (let slot = 0; slot < primitive.textures.length; slot++) {
			const texture = primitive.textures[slot];

			if (this.#boundTextures[slot] !== texture) {
				gl.activeTexture(gl.TEXTURE0 + slot);
				gl.bindTexture(gl.TEXTURE_2D, texture.texture);
				gl.bindSampler(slot, texture.sampler);
				this.#boundTextures[slot] = texture;
			}
		}

		const geometry = primitive.prepared.geometry;

		if (geometry.indices) {
			gl.drawElementsInstanced(
				gl.TRIANGLES,
				geometry.indices.count,
				geometry.indices.format === IndexFormat.Uint16
					? gl.UNSIGNED_SHORT
					: gl.UNSIGNED_INT,
				0,
				count
			);
		} else {
			gl.drawArraysInstanced(gl.TRIANGLES, 0, geometry.vertexCount, count);
		}
	}
}

/** @internal */
export const createWebGl2 = (canvas: HTMLCanvasElement): GraphicsBackend => {
	const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
	assert(gl, 'Could not acquire a WebGL2 canvas');

	return new WebGlBackend(gl);
};
