import { assert } from '@dark-star/ecs';

import { IndexFormat, type ModelAsset, type ModelPrimitive, type TextureAsset } from '../model';
import type { BufferStorage } from './buffer-storage';
import {
	ColorTextureSlot,
	FLOAT32_BYTES,
	FRAME_CLEAR_COLOR,
	INSTANCE_ATTRIBUTE_FLOATS,
	INSTANCE_POSITION_FLOATS,
	instanceVariant,
	mipCount,
	prepareModel,
	textureBytes,
	validateTextureSize,
	VIEW_FLOATS,
	type Frame,
	type GraphicsBackend,
	type ModelBatch,
	type ModelUpload,
	type PreparedPrimitive
} from './frame';
import { GeometryArena } from './geometry-arena';
import { GeometryStorage, type SharedGeometry } from './geometry-storage';
import { InstanceArena, type InstanceAllocation } from './instance-arena';
import { meshPreparation, type MeshShader } from './mesh-layout';
import { SamplerCache, type SamplerDescription, type SharedSampler } from './samplers';
import { GL_TEXTURE_NAMES, glScreenFragment, glScreenVertex, webGlShaders } from './shaders';
import { TextureStorage, type SharedTexture } from './texture-storage';

interface GlGeometry {
	readonly vao: WebGLVertexArrayObject;
	readonly storage: SharedGeometry<WebGLBuffer>;
	allocation?: InstanceAllocation<WebGLBuffer>;
	row: number;
}

interface GlProgram {
	readonly handle: WebGLProgram;
	readonly shader: MeshShader;
	pending?: Promise<void>;
}

interface GlPrimitive {
	readonly geometry: GlGeometry;
	readonly material: GlMaterial;
	readonly programs: readonly GlProgram[];
	readonly prepared: PreparedPrimitive;
}

interface GlMaterial {
	readonly id: number;
	readonly uniform: WebGLBuffer;
	readonly textures: readonly { slot: number; image: GlTexture }[];
	readonly key?: string;
	references: number;
}

interface GlTexture {
	readonly storage: SharedTexture<WebGLTexture>;
	readonly sampler: SharedSampler<WebGLSampler>;
}

interface GlModel {
	allocation?: InstanceAllocation<WebGLBuffer>;
	variant: number;
	readonly primitives: GlPrimitive[];
	readonly geometries: Map<ModelPrimitive, GlGeometry>;
	readonly textures: Map<TextureAsset, (GlTexture | undefined)[]>;
}

interface GlDraw {
	batch: ModelBatch;
	model: GlModel;
	primitive: GlPrimitive;
	program: GlProgram;
}

const VIEW_BINDING = 0;
const DRAW_BINDING = 1;
const POSITION_LOCATION = 5;
const instanceAttributes = [
	[4, 0],
	[3, 4],
	[4, 7]
] as const;

const createBuffer = (gl: WebGL2RenderingContext): WebGLBuffer => {
	const buffer = gl.createBuffer();
	assert(buffer, 'Could not allocate a WebGL buffer');

	return buffer;
};

const bufferStorage = <TData extends Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>>(
	gl: WebGL2RenderingContext,
	target: number,
	usage: number
): BufferStorage<WebGLBuffer, TData> => ({
	maxBufferSize: Number.MAX_SAFE_INTEGER,
	create: (size) => {
		const buffer = createBuffer(gl);

		if (target === gl.ELEMENT_ARRAY_BUFFER) {
			// The first binding declares the buffer's type. Keep other VAOs intact.
			gl.bindVertexArray(null);
		}

		gl.bindBuffer(target, buffer);
		gl.bufferData(target, size, usage);

		return buffer;
	},
	write: (buffer, offset, data, start = 0, count = 0) => {
		gl.bindBuffer(gl.COPY_WRITE_BUFFER, buffer);
		gl.bufferSubData(gl.COPY_WRITE_BUFFER, offset, data, start, count);
	},
	destroy: (buffer) => gl.deleteBuffer(buffer)
});

const compile = (gl: WebGL2RenderingContext, type: number, source: string): WebGLShader => {
	const shader = gl.createShader(type);
	assert(shader, 'Could not allocate a WebGL shader');
	gl.shaderSource(shader, source);
	gl.compileShader(shader);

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

			return program;
		} finally {
			gl.deleteShader(fs);
		}
	} finally {
		gl.deleteShader(vs);
	}
};

const checkLink = (gl: WebGL2RenderingContext, program: WebGLProgram): void => {
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
		assert(false, gl.getProgramInfoLog(program) || 'Could not link a WebGL program');
	}
};

class WebGlBackend implements GraphicsBackend {
	readonly #models = new Map<ModelAsset, GlModel>();
	readonly #programs = new Map<number, GlProgram>();
	readonly #untexturedMaterials = new Map<string, GlMaterial>();
	readonly #textureStorage = new TextureStorage(
		(source, srgb) => ({ value: this.#uploadTexture(source, srgb) }),
		(texture) => this.gl.deleteTexture(texture)
	);
	readonly #samplers = new SamplerCache(
		(description) => ({ value: this.#createSampler(description) }),
		(sampler) => this.gl.deleteSampler(sampler)
	);
	readonly #instances: InstanceArena<WebGLBuffer>;
	readonly #vertices: GeometryArena<WebGLBuffer>;
	readonly #indices: GeometryArena<WebGLBuffer>;
	readonly #geometryStorage: GeometryStorage<WebGLBuffer>;
	readonly #drawModels: GlModel[] = [];
	readonly #opaque: GlDraw[] = [];
	readonly #screen: WebGLProgram;
	readonly #view: WebGLBuffer;
	readonly #framebuffer: WebGLFramebuffer;
	readonly #color: WebGLTexture;
	readonly #depth: WebGLRenderbuffer;
	readonly #depthAttachments: number[];
	readonly #maxTextureSize: number;
	readonly #parallelCompile: KHR_parallel_shader_compile | null;
	readonly #blockFormats?: readonly [readonly number[], readonly number[]];
	readonly #boundTextures: (GlTexture | undefined)[] = new Array(GL_TEXTURE_NAMES.length);
	#boundProgram?: GlProgram;
	#boundMaterial?: GlMaterial;
	#boundVao?: WebGLVertexArrayObject;
	#frontFace: number;
	#cullBack = false;
	#disposed = false;
	#nextMaterial = 0;
	#batchRevision = -1;
	#viewRevision = -1;
	#width = 0;
	#height = 0;

	public constructor(public readonly gl: WebGL2RenderingContext) {
		this.#instances = new InstanceArena(bufferStorage(gl, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW));
		this.#vertices = new GeometryArena(bufferStorage(gl, gl.ARRAY_BUFFER, gl.STATIC_DRAW));
		this.#indices = new GeometryArena(
			bufferStorage(gl, gl.ELEMENT_ARRAY_BUFFER, gl.STATIC_DRAW)
		);
		this.#geometryStorage = new GeometryStorage(this.#vertices, this.#indices);
		this.#maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
		this.#parallelCompile = gl.getExtension('KHR_parallel_shader_compile');
		const bc = gl.getExtension('WEBGL_compressed_texture_s3tc');
		const bcSrgb = gl.getExtension('WEBGL_compressed_texture_s3tc_srgb');

		if (bc && bcSrgb) {
			this.#blockFormats = [
				[
					bc.COMPRESSED_RGBA_S3TC_DXT1_EXT,
					bc.COMPRESSED_RGBA_S3TC_DXT3_EXT,
					bc.COMPRESSED_RGBA_S3TC_DXT5_EXT
				],
				[
					bcSrgb.COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT,
					bcSrgb.COMPRESSED_SRGB_ALPHA_S3TC_DXT3_EXT,
					bcSrgb.COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT
				]
			];
		}
		this.#frontFace = gl.CCW;
		this.#depthAttachments = [gl.DEPTH_ATTACHMENT];

		this.#screen = link(gl, glScreenVertex, glScreenFragment);

		try {
			checkLink(gl, this.#screen);
		} catch (error) {
			gl.deleteProgram(this.#screen);
			throw error;
		}

		this.#view = createBuffer(gl);
		const framebuffer = gl.createFramebuffer();
		const color = gl.createTexture();
		const depth = gl.createRenderbuffer();
		assert(framebuffer && color && depth, 'Could not allocate WebGL render targets');
		this.#framebuffer = framebuffer;
		this.#color = color;
		this.#depth = depth;

		gl.bindBuffer(gl.UNIFORM_BUFFER, this.#view);
		gl.bufferData(gl.UNIFORM_BUFFER, VIEW_FLOATS * FLOAT32_BYTES, gl.DYNAMIC_DRAW);
		gl.bindBufferBase(gl.UNIFORM_BUFFER, VIEW_BINDING, this.#view);
		gl.useProgram(this.#screen);
		gl.uniform1i(gl.getUniformLocation(this.#screen, 'sceneColor'), 0);
	}

	public get needsInstanceCapacityHint(): boolean {
		return this.#instances.empty;
	}

	public get supportsBlockTextures(): boolean {
		return this.#blockFormats !== undefined;
	}

	public *prepare(asset: ModelAsset): ModelUpload {
		const model: GlModel = {
			variant: 0,
			primitives: [],
			geometries: new Map(),
			textures: new Map()
		};
		this.#models.set(asset, model);

		for (const prepared of prepareModel(asset).primitives) {
			const { shaders, vertices, bytes } = meshPreparation(prepared);
			const programs = shaders.map((shader) => this.#program(shader));
			const pending = programs.flatMap(({ pending }) => (pending ? [pending] : []));

			if (pending.length !== 0) {
				yield Promise.all(pending);
			}

			const source = prepared.geometry;
			let geometry = model.geometries.get(source);

			if (!geometry) {
				const storage = yield* this.#geometryStorage.acquire(
					asset,
					source,
					vertices,
					bytes
				);
				geometry = this.#geometry(storage);
				model.geometries.set(source, geometry);
			}

			const material = yield* this.#material(model, prepared, shaders[0].textures);
			model.primitives.push({ prepared, geometry, material, programs });
		}
	}

	public draw(frame: Frame): boolean {
		const gl = this.gl;

		if (gl.isContextLost()) {
			return false;
		}

		const batches = frame.batches;
		const batchesChanged = this.#batchRevision !== frame.batchRevision;

		if (batchesChanged) {
			this.#instances.reserve(batches, frame.instanceCapacityHint);
			this.#collectDraws(batches);
		}

		this.#instances.uploadDirty(frame.dirtyBatches, this.#drawModels);
		this.#batchRevision = frame.batchRevision;

		this.#resize(frame.width, frame.height);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
		gl.viewport(0, 0, frame.width, frame.height);
		gl.enable(gl.DEPTH_TEST);
		gl.depthMask(true);
		gl.disable(gl.BLEND);
		const { r, g, b, a } = FRAME_CLEAR_COLOR;
		gl.clearColor(r, g, b, a);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

		if (this.#viewRevision !== frame.viewRevision) {
			gl.bindBuffer(gl.UNIFORM_BUFFER, this.#view);
			gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frame.view);
			this.#viewRevision = frame.viewRevision;
		}

		for (const { batch, model, primitive, program } of this.#opaque) {
			this.#drawPrimitive(model, primitive, program, 0, batch.count);
		}

		if (frame.transparent.length > 0) {
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
			gl.depthMask(false);

			for (const draw of frame.transparent) {
				const model = this.#models.get(draw.batch.model)!;
				const primitive = model.primitives[draw.primitive];
				this.#drawPrimitive(
					model,
					primitive,
					primitive.programs[model.variant],
					draw.row,
					draw.count
				);
			}

			gl.depthMask(true);
			gl.disable(gl.BLEND);
		}

		gl.invalidateFramebuffer(gl.FRAMEBUFFER, this.#depthAttachments);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.bindVertexArray(null);
		this.#boundVao = undefined;
		gl.disable(gl.DEPTH_TEST);
		this.#setCullBack(false);
		gl.useProgram(this.#screen);
		this.#boundProgram = undefined;
		gl.activeTexture(gl.TEXTURE0);
		gl.bindSampler(0, null);
		gl.bindTexture(gl.TEXTURE_2D, this.#color);
		this.#boundTextures[0] = undefined;
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		return true;
	}

	public release(asset: ModelAsset): void {
		const model = this.#models.get(asset);

		if (model === undefined) {
			return;
		}

		this.#models.delete(asset);
		const gl = this.gl;

		if (model.allocation) {
			this.#instances.release(model.allocation);
			this.#batchRevision = -1;
		}

		for (const primitive of model.primitives) {
			this.#releaseMaterial(primitive.material);
		}

		for (const geometry of model.geometries.values()) {
			gl.deleteVertexArray(geometry.vao);
			this.#geometryStorage.release(geometry.storage);
		}

		for (const variants of model.textures.values()) {
			for (const entry of variants) {
				if (entry) {
					this.#textureStorage.release(entry.storage);
					this.#samplers.release(entry.sampler);
				}
			}
		}

		this.#boundTextures.fill(undefined);
	}

	public [Symbol.dispose](): void {
		this.#disposed = true;

		for (const asset of this.#models.keys()) {
			this.release(asset);
		}

		const gl = this.gl;
		this.#instances[Symbol.dispose]();
		this.#vertices[Symbol.dispose]();
		this.#indices[Symbol.dispose]();

		for (const program of this.#programs.values()) {
			gl.deleteProgram(program.handle);
		}

		this.#programs.clear();
		this.#opaque.length = 0;
		this.#drawModels.length = 0;
		gl.deleteFramebuffer(this.#framebuffer);
		gl.deleteRenderbuffer(this.#depth);
		gl.deleteTexture(this.#color);
		gl.deleteBuffer(this.#view);
		gl.deleteProgram(this.#screen);
	}

	#collectDraws(batches: readonly ModelBatch[]): void {
		let count = 0;
		this.#drawModels.length = batches.length;

		for (const [index, batch] of batches.entries()) {
			const model = this.#models.get(batch.model)!;
			model.variant = instanceVariant(batch);
			this.#drawModels[index] = model;

			for (const primitive of model.primitives) {
				if (!primitive.prepared.blend) {
					const program = primitive.programs[model.variant];
					const draw = (this.#opaque[count++] ??= { batch, model, primitive, program });
					draw.batch = batch;
					draw.model = model;
					draw.primitive = primitive;
					draw.program = program;
				}
			}
		}

		this.#opaque.length = count;
		this.#opaque.sort(
			(a, b) =>
				a.program.shader.key - b.program.shader.key ||
				a.primitive.material.id - b.primitive.material.id
		);
	}

	#program(shader: MeshShader): GlProgram {
		const cached = this.#programs.get(shader.key);

		if (cached) {
			return cached;
		}

		const gl = this.gl;
		const { vertex, fragment } = webGlShaders(shader);
		const program: GlProgram = { shader, handle: link(gl, vertex, fragment) };
		this.#programs.set(shader.key, program);
		program.pending = this.#finishProgram(program).then(
			() => {
				program.pending = undefined;
			},
			(error: unknown) => {
				if (!this.#disposed) {
					this.#programs.delete(shader.key);
					gl.deleteProgram(program.handle);
				}

				throw error;
			}
		);

		return program;
	}

	async #finishProgram(program: GlProgram): Promise<void> {
		const gl = this.gl;
		const { handle, shader } = program;
		const extension = this.#parallelCompile;

		while (
			!this.#disposed &&
			extension &&
			!gl.getProgramParameter(handle, extension.COMPLETION_STATUS_KHR)
		) {
			await new Promise((resolve) => setTimeout(resolve, 0));
		}

		if (this.#disposed) {
			return;
		}

		checkLink(gl, handle);
		gl.uniformBlockBinding(handle, gl.getUniformBlockIndex(handle, 'View'), VIEW_BINDING);
		gl.uniformBlockBinding(handle, gl.getUniformBlockIndex(handle, 'Draw'), DRAW_BINDING);
		gl.useProgram(handle);
		this.#boundProgram = undefined;

		for (const [slot, name] of GL_TEXTURE_NAMES.entries()) {
			if ((shader.textures & (1 << slot)) !== 0) {
				gl.uniform1i(gl.getUniformLocation(handle, name), slot);
			}
		}
	}

	#resize(width: number, height: number): void {
		if (width === this.#width && height === this.#height) {
			return;
		}

		const gl = this.gl;
		this.#boundTextures.fill(undefined);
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

	*#material(
		model: GlModel,
		primitive: PreparedPrimitive,
		textureMask: number
	): Generator<number, GlMaterial> {
		const { uniforms } = primitive;
		const key =
			textureMask === 0
				? new Uint32Array(uniforms.buffer, uniforms.byteOffset, uniforms.length).join(',')
				: undefined;
		const cached = key === undefined ? undefined : this.#untexturedMaterials.get(key);

		if (cached) {
			cached.references++;
			return cached;
		}

		const textures: { slot: number; image: GlTexture }[] = [];

		for (const [slot, source] of primitive.textures.entries()) {
			if (source && (textureMask & (1 << slot)) !== 0) {
				const srgb =
					slot === ColorTextureSlot.BaseColor || slot === ColorTextureSlot.Emissive;
				let variants = model.textures.get(source);

				if (!variants) {
					variants = [];
					model.textures.set(source, variants);
				}

				let image = variants[Number(srgb)];

				if (!image) {
					if (!this.#textureStorage.find(source, srgb)) {
						validateTextureSize(source, this.#maxTextureSize);
						yield textureBytes(source);
					}
					image = this.#createTexture(source, srgb);
					variants[Number(srgb)] = image;
				}

				textures.push({ slot, image });
			}
		}

		yield uniforms.byteLength;
		const gl = this.gl;
		const uniform = createBuffer(gl);
		gl.bindBuffer(gl.UNIFORM_BUFFER, uniform);
		gl.bufferData(gl.UNIFORM_BUFFER, uniforms, gl.STATIC_DRAW);
		const material = { id: this.#nextMaterial++, uniform, textures, key, references: 1 };

		if (key !== undefined) {
			this.#untexturedMaterials.set(key, material);
		}

		return material;
	}

	#releaseMaterial(material: GlMaterial): void {
		if (--material.references === 0) {
			this.gl.deleteBuffer(material.uniform);

			if (this.#boundMaterial === material) {
				this.#boundMaterial = undefined;
			}

			if (material.key !== undefined) {
				this.#untexturedMaterials.delete(material.key);
			}
		}
	}

	#createTexture(source: TextureAsset, srgb: boolean): GlTexture {
		const sampler = this.#samplers.acquire(source);

		try {
			return { storage: this.#textureStorage.acquire(source, srgb), sampler };
		} catch (error) {
			this.#samplers.release(sampler);
			throw error;
		}
	}

	#createSampler(description: SamplerDescription): WebGLSampler {
		const gl = this.gl;
		const sampler = gl.createSampler();
		assert(sampler, 'Could not allocate a WebGL sampler');

		try {
			gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, description.wrapS);
			gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, description.wrapT);
			gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, description.magFilter);
			gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, description.minFilter);
			return sampler;
		} catch (error) {
			gl.deleteSampler(sampler);
			throw error;
		}
	}

	#uploadTexture(source: TextureAsset, srgb: boolean): WebGLTexture {
		const gl = this.gl;
		const texture = gl.createTexture();
		assert(texture, 'Could not allocate a WebGL texture');

		this.#boundTextures.fill(undefined);
		gl.bindTexture(gl.TEXTURE_2D, texture);
		const { image } = source;
		const levels = mipCount(source);

		try {
			if ('levels' in image) {
				const format = this.#blockFormats?.[Number(srgb)][image.format];
				assert(format !== undefined, 'BC texture compression is unavailable in WebGL2');
				let { width, height } = image;

				for (let level = 0; level < levels; level++) {
					gl.compressedTexImage2D(
						gl.TEXTURE_2D,
						level,
						format,
						width,
						height,
						0,
						image.levels[level]
					);
					width = Math.max(1, Math.floor(width / 2));
					height = Math.max(1, Math.floor(height / 2));
				}
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels - 1);
			} else {
				gl.texImage2D(
					gl.TEXTURE_2D,
					0,
					srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					image
				);

				if (levels > 1) {
					gl.generateMipmap(gl.TEXTURE_2D);
				}
			}

			return texture;
		} catch (error) {
			gl.deleteTexture(texture);
			throw error;
		}
	}

	#geometry(storage: SharedGeometry<WebGLBuffer>): GlGeometry {
		const gl = this.gl;
		const {
			vertex,
			index,
			source: { layout }
		} = storage;
		let vao: WebGLVertexArrayObject | null = null;

		try {
			vao = gl.createVertexArray();
			assert(vao, 'Could not allocate a WebGL vertex array');
			gl.bindVertexArray(vao);
			this.#boundVao = undefined;
			gl.bindBuffer(gl.ARRAY_BUFFER, vertex.slab.buffer);

			for (const { shaderLocation, width, offset } of layout.buffer.attributes) {
				gl.enableVertexAttribArray(shaderLocation);
				gl.vertexAttribPointer(
					shaderLocation,
					width,
					gl.FLOAT,
					false,
					layout.buffer.arrayStride,
					vertex.offset + offset
				);
			}

			if (index) {
				gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index.slab.buffer);
			}

			return { vao, storage, row: -1 };
		} catch (error) {
			gl.deleteVertexArray(vao);
			this.#geometryStorage.release(storage);

			throw error;
		}
	}

	#setCullBack(cull: boolean): void {
		if (this.#cullBack !== cull) {
			const gl = this.gl;

			if (cull) {
				gl.enable(gl.CULL_FACE);
			} else {
				gl.disable(gl.CULL_FACE);
			}

			this.#cullBack = cull;
		}
	}

	#drawPrimitive(
		model: GlModel,
		primitive: GlPrimitive,
		program: GlProgram,
		row: number,
		count: number
	): void {
		const gl = this.gl;
		const { geometry, material } = primitive;

		if (this.#boundProgram !== program) {
			gl.useProgram(program.handle);
			this.#boundProgram = program;
			const { shader } = program;
			const frontFace = shader.flipFrontFace ? gl.CW : gl.CCW;

			if (this.#frontFace !== frontFace) {
				gl.frontFace(frontFace);
				this.#frontFace = frontFace;
			}

			this.#setCullBack(!shader.doubleSided && !shader.varyingWinding);
		}

		if (this.#boundVao !== geometry.vao) {
			gl.bindVertexArray(geometry.vao);
			this.#boundVao = geometry.vao;
		}

		const allocation = model.allocation!;

		if (geometry.allocation !== allocation || geometry.row !== row) {
			this.#bindInstances(allocation, row);
			geometry.allocation = allocation;
			geometry.row = row;
		}

		if (this.#boundMaterial !== material) {
			gl.bindBufferBase(gl.UNIFORM_BUFFER, DRAW_BINDING, material.uniform);
			this.#boundMaterial = material;
		}

		for (const { slot, image } of material.textures) {
			const bound = this.#boundTextures[slot];

			if (bound !== image) {
				if (bound?.storage !== image.storage) {
					gl.activeTexture(gl.TEXTURE0 + slot);
					gl.bindTexture(gl.TEXTURE_2D, image.storage.value);
				}
				if (bound?.sampler !== image.sampler) {
					gl.bindSampler(slot, image.sampler.value);
				}
				this.#boundTextures[slot] = image;
			}
		}

		const source = primitive.prepared.geometry;

		if (source.indices) {
			gl.drawElementsInstanced(
				gl.TRIANGLES,
				source.indices.count,
				source.indices.format === IndexFormat.Uint16 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT,
				geometry.storage.index!.offset,
				count
			);
		} else {
			gl.drawArraysInstanced(gl.TRIANGLES, 0, source.vertexCount, count);
		}
	}

	#bindInstances(allocation: InstanceAllocation<WebGLBuffer>, row: number): void {
		const gl = this.gl;
		const { slab, start } = allocation;
		const first = start + row;
		const positionStride = INSTANCE_POSITION_FLOATS * FLOAT32_BYTES;
		const attributeStride = INSTANCE_ATTRIBUTE_FLOATS * FLOAT32_BYTES;
		gl.bindBuffer(gl.ARRAY_BUFFER, slab.positions.buffer);
		gl.enableVertexAttribArray(POSITION_LOCATION);
		gl.vertexAttribPointer(
			POSITION_LOCATION,
			INSTANCE_POSITION_FLOATS,
			gl.FLOAT,
			false,
			positionStride,
			first * positionStride
		);
		gl.vertexAttribDivisor(POSITION_LOCATION, 1);

		gl.bindBuffer(gl.ARRAY_BUFFER, slab.attributes.buffer);

		for (const [index, [size, offset]] of instanceAttributes.entries()) {
			const location = POSITION_LOCATION + index + 1;
			gl.enableVertexAttribArray(location);
			gl.vertexAttribPointer(
				location,
				size,
				gl.FLOAT,
				false,
				attributeStride,
				first * attributeStride + offset * FLOAT32_BYTES
			);
			gl.vertexAttribDivisor(location, 1);
		}
	}
}

/** @internal */
export const createWebGl2 = (canvas: HTMLCanvasElement): GraphicsBackend => {
	const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
	assert(gl, 'Could not acquire a WebGL2 canvas');

	return new WebGlBackend(gl);
};
