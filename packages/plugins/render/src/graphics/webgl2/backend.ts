import { assert } from '@dark-star/ecs';

import { modelAnimations, type BakedBones } from '../../animation/baked-bones';
import type { SkyImage } from '../../loaders/sky';
import { IndexFormat, type ModelAsset, type ModelPrimitive, type TextureAsset } from '../../model';
import { ShadowPass } from '../../shadows/directional-shadows';
import type { RenderOptions } from '../../render-options';
import type { BufferStorage } from '../buffer-storage';
import {
	ColorTextureSlot,
	FLOAT32_BYTES,
	frameClearColor,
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
	type PreparedPrimitive,
	type PreparedTexture,
	type ViewFrame
} from '../frame';
import { GeometryArena } from '../geometry-arena';
import { GeometryStorage, type SharedGeometry } from '../geometry-storage';
import {
	InstanceArena,
	InstanceDraws,
	type InstanceAllocation,
	type InstanceDraw
} from '../instance-arena';
import { takeMaskedMips } from '../masked-mips';
import { MeshAttribute, meshPreparation, type MeshShader } from '../mesh-layout';
import { PaletteStorage, type SharedPalette } from '../palette-storage';
import { SamplerCache, type SamplerDescription, type SharedSampler } from '../samplers';
import { TextureStorage, type SharedTexture } from '../texture-storage';
import { ViewProfiles, type ViewFeatures } from '../view-features';
import { DrawCommands, type InstancedMultiDraw } from './multi-draw';
import { GL_TEXTURE_NAMES, glScreenFragment, glScreenVertex, webGlShaders } from './shaders';
import { GlShadowMap, SHADOW_BINDING, SHADOW_UNIT } from './shadow-map';
import { GlSky } from './sky';
import { GlParticles } from './particles';
import { GlSprites, glSpriteFragment, glSpriteVertex } from './sprites';
import { GlTimer } from './timer';

interface GlGeometry {
	readonly vao: WebGLVertexArrayObject;
	readonly storage: SharedGeometry<WebGLBuffer>;
	positions?: WebGLBuffer;
	row: number;
	attributes?: boolean;
}

interface GlProgram {
	readonly pass: ShadowPass;
	readonly handle: WebGLProgram;
	readonly shader: MeshShader;
	pending?: Promise<void>;
	failed?: boolean;
}

interface GlPrimitive {
	readonly geometry: GlGeometry;
	readonly material: GlMaterial;
	readonly programs: readonly GlProgram[];
	readonly prepared: PreparedPrimitive;
}

interface GlMaterial {
	readonly bones?: WebGLTexture;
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
	bones?: SharedPalette<WebGLTexture>;
	readonly primitives: GlPrimitive[];
	readonly geometries: Map<ModelPrimitive, GlGeometry>;
	readonly textures: Map<TextureAsset, (GlTexture | undefined)[]>;
}

type GlInstanceDraw = InstanceDraw<WebGLBuffer, GlModel>;

interface GlDraw {
	batch: ModelBatch;
	instances: GlInstanceDraw;
	primitive: GlPrimitive;
	program: GlProgram;
	direct?: GlProgram;
}

class GlView {
	public features?: ViewFeatures;
	public programRevision = -1;
	public shadows?: GlShadowMap<GlModel>;
	public readonly draws = new InstanceDraws<WebGLBuffer, GlModel>();
	public readonly opaque: GlDraw[] = [];
	public readonly multiBatches = new Map<number, DrawCommands>();
	public batchRevision = -1;
	public orderRevision?: number;
	public directReady = false;
}

const VIEW_BINDING = 0;
const DRAW_BINDING = 1;
const SHADOW_PASS_SHIFT = 21;
const PROFILE_SHIFT = SHADOW_PASS_SHIFT + 2;
const POSITION_LOCATION = 5;
const BONE_UNIT = SHADOW_UNIT + 1;
const MIN_MULTI_DRAWS = 4;
/** Multi-draw stores each index buffer byte offset in an Int32Array. */
const MAX_MULTI_DRAW_OFFSET = 0x7fff_ffff;

const srgb = (value: number): number =>
	value < 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;

const createBuffer = (gl: WebGL2RenderingContext): WebGLBuffer => {
	const buffer = gl.createBuffer();
	assert(buffer, 'Could not allocate a WebGL buffer');

	return buffer;
};

const bufferStorage = <TData extends Float32Array | Uint8Array<ArrayBuffer>>(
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

const link = (gl: WebGL2RenderingContext, vertex: string, fragment: string, outputs?: string[]): WebGLProgram => {
	const vs = compile(gl, gl.VERTEX_SHADER, vertex);

	try {
		const fs = compile(gl, gl.FRAGMENT_SHADER, fragment);

		try {
			const program = gl.createProgram();
			assert(program, 'Could not allocate a WebGL program');
			gl.attachShader(program, vs);
			gl.attachShader(program, fs);
			if (outputs) {
				gl.transformFeedbackVaryings(program, outputs, gl.INTERLEAVED_ATTRIBS);
			}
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

/** Fullscreen passes use their program immediately, without a fallback variant. */
const linkChecked = (gl: WebGL2RenderingContext, vertex: string, fragment: string, outputs?: string[]): WebGLProgram => {
	const program = link(gl, vertex, fragment, outputs);

	try {
		checkLink(gl, program);

		return program;
	} catch (error) {
		gl.deleteProgram(program);
		throw error;
	}
};

class WebGlBackend implements GraphicsBackend {
	readonly #clearColor;
	readonly #directClear;
	readonly #timer?: GlTimer;
	#shadowTimer?: GlTimer;
	#shadowDrawn = false;
	#sky?: GlSky;
	#sprites?: GlSprites;
	#particles?: GlParticles;

	readonly #models = new Map<ModelAsset, GlModel>();
	readonly #programs = new Map<number, GlProgram>();
	readonly #profiles = new ViewProfiles();
	readonly #untexturedMaterials = new Map<string, GlMaterial>();
	readonly #palettes = new PaletteStorage(
		(source) => this.#uploadPalette(source),
		(texture) => this.gl.deleteTexture(texture)
	);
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
	readonly #views = new Map<ViewFrame, GlView>();
	readonly #multiDraw: InstancedMultiDraw | null;
	readonly #multiVao: WebGLVertexArrayObject | null;
	readonly #screen: WebGLProgram;
	readonly #view: WebGLBuffer;
	readonly #framebuffer: WebGLFramebuffer;
	readonly #color: WebGLTexture;
	readonly #depth: WebGLRenderbuffer;
	readonly #depthAttachments: number[];
	readonly #maxTextureSize: number;
	readonly #parallelCompile: KHR_parallel_shader_compile | null;
	readonly #canvasHasDepth: boolean;
	readonly #blockFormats?: readonly [readonly number[], readonly number[]];
	readonly #boundTextures: (GlTexture | undefined)[] = new Array(GL_TEXTURE_NAMES.length);
	#boundProgram?: GlProgram;
	#boundMaterial?: GlMaterial;
	#boundVao?: WebGLVertexArrayObject;
	#frontFace: number;
	#cullBack = false;
	#disposed = false;
	#programRevision = 0;
	#nextMaterial = 0;
	#canvasPathFailed = false;
	#boundView?: ViewFrame;
	#viewRevision = -1;
	#width = 0;
	#height = 0;

	public constructor(
		public readonly gl: WebGL2RenderingContext,
		options: RenderOptions
	) {
		this.#clearColor = frameClearColor(options.clearColor);
		const { r, g, b } = this.#clearColor;
		this.#directClear = [srgb(r), srgb(g), srgb(b)];
		if (options.profile) {
			this.#timer = new GlTimer(gl);
		}
		this.#canvasHasDepth = gl.getContextAttributes()?.depth ?? false;
		this.#multiDraw = options.webglMultiDraw
			? gl.getExtension('WEBGL_multi_draw_instanced_base_vertex_base_instance')
			: null;
		this.#multiVao = this.#multiDraw && gl.createVertexArray();
		this.#instances = new InstanceArena(bufferStorage(gl, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW));
		this.#vertices = new GeometryArena(bufferStorage(gl, gl.ARRAY_BUFFER, gl.STATIC_DRAW));
		this.#indices = new GeometryArena(
			bufferStorage(gl, gl.ELEMENT_ARRAY_BUFFER, gl.STATIC_DRAW)
		);
		this.#geometryStorage = new GeometryStorage(
			this.#vertices,
			this.#indices,
			this.#multiVao !== null
		);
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

		this.#screen = linkChecked(gl, glScreenVertex, glScreenFragment);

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

	public get maxShadowMapSize(): number {
		return this.#maxTextureSize;
	}

	public get needsInstanceCapacityHint(): boolean {
		return this.#instances.empty;
	}

	public get supportsBlockTextures(): boolean {
		return this.#blockFormats !== undefined;
	}

	public *prepare(asset: ModelAsset): ModelUpload {
		const model: GlModel = {
			primitives: [],
			geometries: new Map(),
			textures: new Map()
		};
		this.#models.set(asset, model);

		const animation = modelAnimations.get(asset);

		if (animation) {
			model.bones = yield* this.#palettes.acquire(animation);
		}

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

		if (frame.particles?.pages.length && !this.#particles) {
			this.#particles = new GlParticles(gl, linkChecked, this.#textureStorage, this.#maxTextureSize);
			this.#boundVao = undefined;
		}
		this.#particles?.prepare(frame.particles);
		if (this.#particles?.simulated) {
			this.#boundVao = undefined;
			this.#boundProgram = undefined;
		}
		let opaque = !frame.sprites?.count && !frame.particles?.pages.length;
		this.#shadowDrawn = false;
		for (const view of frame.views) {
			this.#prepareView(view);
			// Partial skies blend in the linear framebuffer before sRGB presentation.
			opaque &&= view.transparent.length === 0 && !view.sky?.blended;
		}

		if (this.#shadowDrawn) {
			this.#shadowTimer?.end();
		}
		let direct = opaque && this.#canvasHasDepth;
		if (direct) {
			for (const view of frame.views) {
				direct = this.#prepareDirect(this.#views.get(view)!) && direct;
			}
		}
		if (!direct) {
			this.#resize(frame.width, frame.height);
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, direct ? null : this.#framebuffer);
		gl.enable(gl.DEPTH_TEST);
		gl.depthMask(true);
		gl.disable(gl.BLEND);
		this.#timer?.begin();
		const { r, g, b, a } = this.#clearColor;
		gl.clearColor(
			direct ? this.#directClear[0] : r,
			direct ? this.#directClear[1] : g,
			direct ? this.#directClear[2] : b,
			a
		);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

		if (frame.fullscreen) {
			gl.viewport(0, 0, frame.width, frame.height);
			this.#drawView(frame.views[0], direct);
		} else {
			gl.enable(gl.SCISSOR_TEST);
			for (const view of frame.views) {
				const bottom = frame.height - view.y - view.height;
				gl.viewport(view.x, bottom, view.width, view.height);
				gl.scissor(view.x, bottom, view.width, view.height);
				if (view.clearRegion) {
					gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
				}
				this.#drawView(view, direct);
			}
			gl.disable(gl.SCISSOR_TEST);
		}
		if (frame.sprites?.count) {
			if (!this.#sprites) {
				const program = linkChecked(gl, glSpriteVertex, glSpriteFragment);
				this.#sprites = new GlSprites(gl, program, this.#textureStorage, this.#maxTextureSize);
			}

			this.#setCullBack(false);
			this.#sprites.draw(frame.sprites, frame.height);
		}
		if (this.#particles?.hasFlat && frame.sprites) {
			this.#setCullBack(false);
			gl.disable(gl.DEPTH_TEST);
			gl.enable(gl.BLEND);
			for (const view of frame.sprites.views) {
				gl.viewport(view.x, frame.height - view.y - view.height, view.width, view.height);
				this.#particles.draw(gl, view);
			}
			gl.disable(gl.BLEND);
		}
		if (!direct) {
			this.#present(frame);
		}
		this.#timer?.end();
		return true;
	}

	#drawShadows(frame: ViewFrame, view: GlView): void {
		const shadows = frame.shadows;
		if (view.shadows && (!shadows?.active || !view.shadows.matches(shadows))) {
			view.shadows.clear();
			view.shadows = undefined;
			view.batchRevision = -1;
		}
		if (!shadows?.active) {
			return;
		}

		const gl = this.gl;
		const fresh = !view.shadows;
		if (fresh) {
			view.batchRevision = -1;
		}
		const map = view.shadows ??= new GlShadowMap(gl, shadows, this.#instances);
		for (let i = 0; i < shadows.cascades.length; i++) {
			const cascade = shadows.cascades[i];
			if (!fresh && !cascade.dirty) {
				continue;
			}
			if (!this.#shadowDrawn) {
				this.#shadowDrawn = true;
				gl.enable(gl.DEPTH_TEST);
				gl.depthMask(true);
				gl.disable(gl.BLEND);
				if (this.#timer) {
					this.#shadowTimer ??= new GlTimer(gl);
					this.#shadowTimer.begin();
				}
			}

			const reuse = map.begin(i, cascade.cacheFixed, !fresh && cascade.retainDepth);
			const drawFixed = !reuse || cascade.extendFixed;
			// A moving caster just entered a static-only map. Save its clean
			// depth directly before the first moving draw.
			if (cascade.cacheFixed && cascade.retainDepth && !drawFixed) {
				map.store(i);
			}

			gl.bindBuffer(gl.UNIFORM_BUFFER, this.#view);
			gl.bufferSubData(gl.UNIFORM_BUFFER, 0, cascade.matrix);
			this.#boundView = undefined;
			for (let layer = drawFixed ? 0 : 1; layer < 2; layer++) {
				const batches = (layer ? cascade.moving : cascade.fixed).batches;
				const draws = map.layers[i * 2 + layer];
				draws.update(batches, this.#models);
				this.#instances.uploadDirty(batches, draws.active);
				for (const batch of batches) {
					const start = !layer && reuse ? cascade.fixed.starts[batch.activeIndex] : 0;
					if (start === batch.count) {
						continue;
					}

					const draw = draws.active[batch.activeIndex];
					const variant = instanceVariant(batch);
					for (const primitive of draw.model.primitives) {
						if (!primitive.prepared.blend) {
							const program = this.#program(primitive.programs[variant].shader, false, ShadowPass.Depth);
							this.#drawPrimitive(draw.allocation!, primitive, program, start, batch.count - start);
						}
					}
				}
				if (!layer && cascade.cacheFixed) {
					map.store(i);
				}
			}
		}
	}

	#prepareView(frame: ViewFrame): void {
		let view = this.#views.get(frame);
		if (view === undefined) {
			view = new GlView();
			this.#views.set(frame, view);
		}

		if (frame.shadows || view.shadows) {
			this.#drawShadows(frame, view);
		}
		const { batches } = frame;
		const features = this.#profiles.resolve(frame);
		const programsChanged =
			view.features !== features || view.programRevision !== this.#programRevision;
		view.features = features;
		view.programRevision = this.#programRevision;
		const batchesChanged = view.batchRevision !== frame.batchRevision;
		const orderChanged = view.orderRevision !== frame.opaqueOrder?.revision;
		if (batchesChanged) {
			this.#instances.reserve(batches, frame.instanceCapacityHint);
			view.draws.update(batches, this.#models);
		}
		if (batchesChanged || orderChanged || programsChanged) {
			this.#collectDraws(view, batches, frame.opaqueOrder?.buckets);
			view.orderRevision = frame.opaqueOrder?.revision;
		}

		this.#instances.uploadDirty(frame.dirtyBatches, view.draws.active);
		if ((batchesChanged || orderChanged || programsChanged) && this.#multiVao) {
			this.#collectMultiDraws(view);
		}
		view.batchRevision = frame.batchRevision;
	}

	#drawView(frame: ViewFrame, direct: boolean): void {
		const gl = this.gl;
		const view = this.#views.get(frame)!;
		if (this.#boundView !== frame || this.#viewRevision !== frame.viewRevision) {
			gl.bindBuffer(gl.UNIFORM_BUFFER, this.#view);
			gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frame.view, 0, frame.viewFloats);
			this.#boundView = frame;
			this.#viewRevision = frame.viewRevision;
		}

		view.shadows?.bind(frame.shadows!);
		this.#drawOpaque(view, direct);

		if (frame.sky?.count) {
			this.#sky ??= new GlSky(gl, linkChecked);
			this.#setCullBack(false);
			this.#boundVao = undefined;
			this.#boundProgram = undefined;
			this.#boundTextures[0] = undefined;
			this.#sky.draw(frame.sky, direct);
		}

		if (frame.transparent.length !== 0) {
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
			gl.depthMask(false);

			for (const draw of frame.transparent) {
				const { model, allocation, variant } = view.draws.active[draw.batch.activeIndex];
				const primitive = model.primitives[draw.primitive];
				this.#drawPrimitive(
					allocation!,
					primitive,
					this.#surface(view, draw.batch, primitive.programs[variant]),
					draw.row,
					draw.count
				);
			}

			gl.depthMask(true);
			gl.disable(gl.BLEND);
		}
		if (this.#particles?.hasSpatial) {
			if (this.#particles.hasSoft) {
				this.#particles.captureDepth(this.#framebuffer, this.#width, this.#height);
			}
			this.#setCullBack(false);
			gl.enable(gl.BLEND);
			gl.depthMask(false);
			gl.activeTexture(gl.TEXTURE0);
			this.#particles.draw(gl, frame);
			gl.depthMask(true);
			gl.disable(gl.BLEND);
			this.#boundVao = undefined;
			this.#boundProgram = undefined;
			this.#boundMaterial = undefined;
			this.#boundTextures[0] = undefined;
		}
	}

	#present(frame: Frame): void {
		const gl = this.gl;
		gl.invalidateFramebuffer(gl.FRAMEBUFFER, this.#depthAttachments);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		if (!frame.fullscreen || frame.sprites?.count || this.#particles?.hasFlat) {
			gl.viewport(0, 0, frame.width, frame.height);
		}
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
	}

	public releaseSky(image: SkyImage): void {
		this.#sky?.release(image);
	}

	public releaseSpriteTexture(texture: TextureAsset): void {
		this.#particles?.textures.release(texture);
		this.#sprites?.textures.release(texture);
	}

	public releaseView(frame: ViewFrame): void {
		this.#views.get(frame)?.shadows?.clear();
		this.#views.get(frame)?.draws.clear(this.#instances);
		this.#views.delete(frame);
		if (this.#boundView === frame) {
			this.#boundView = undefined;
		}
	}

	public release(asset: ModelAsset): void {
		if (this.#particles) {
			for (const texture of asset.textures) {
				this.#particles.textures.release(texture);
			}
		}
		const model = this.#models.get(asset);

		if (model === undefined) {
			return;
		}

		this.#models.delete(asset);
		const gl = this.gl;

		if (model.bones) {
			this.#palettes.release(model.bones);
		}

		for (const view of this.#views.values()) {
			view.shadows?.release(asset);
			if (view.draws.release(asset, this.#instances)) {
				view.batchRevision = -1;
			}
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

	public get shadowGpuMilliseconds(): number | undefined {
		return this.#shadowDrawn ? this.#shadowTimer?.milliseconds : 0;
	}

	public get gpuMilliseconds(): number | undefined {
		return this.#timer?.milliseconds;
	}

	public [Symbol.dispose](): void {
		this.#sky?.[Symbol.dispose]();
		this.#sprites?.[Symbol.dispose]();
		this.#particles?.[Symbol.dispose]();
		this.#timer?.[Symbol.dispose]();
		this.#shadowTimer?.[Symbol.dispose]();
		this.#disposed = true;

		for (const frame of this.#views.keys()) {
			this.releaseView(frame);
		}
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
		gl.deleteFramebuffer(this.#framebuffer);
		gl.deleteRenderbuffer(this.#depth);
		gl.deleteTexture(this.#color);
		gl.deleteBuffer(this.#view);
		gl.deleteProgram(this.#screen);
		gl.deleteVertexArray(this.#multiVao);
	}

	/** Use the original material until the camera-specific program has linked successfully. */
	#surface(view: GlView, batch: ModelBatch, program: GlProgram): GlProgram {
		const receive = view.shadows && batch.layout.receiver >= 0 && !program.shader.unlit;
		if (view.features) {
			const pass = receive ? ShadowPass.Receive : ShadowPass.Off;
			const specialized = this.#program(program.shader, false, pass, view.features);
			if (!specialized.pending && !specialized.failed) {
				return specialized;
			}
		}

		return receive ? this.#program(program.shader, false, ShadowPass.Receive) : program;
	}

	#collectDraws(view: GlView, batches: readonly ModelBatch[], depth?: Uint8Array): void {
		view.directReady = false;
		let count = 0;

		for (const [index, batch] of batches.entries()) {
			const instances = view.draws.active[index];
			const variant = instanceVariant(batch);
			instances.variant = variant;

			for (const primitive of instances.model.primitives) {
				if (!primitive.prepared.blend) {
					const program = this.#surface(view, batch, primitive.programs[variant]);
					const draw = (view.opaque[count++] ??= { batch, instances, primitive, program });
					draw.batch = batch;
					draw.instances = instances;
					draw.primitive = primitive;
					draw.program = program;
					draw.direct = undefined;
				}
			}
		}

		view.opaque.length = count;
		view.opaque.sort(
			(a, b) =>
				(depth ? depth[a.batch.activeIndex] - depth[b.batch.activeIndex] : 0) ||
				a.program.shader.key - b.program.shader.key ||
				a.primitive.material.id - b.primitive.material.id
		);
	}

	#prepareDirect(view: GlView): boolean {
		if (this.#canvasPathFailed) {
			return false;
		}
		if (!view.directReady) {
			let ready = true;
			for (const draw of view.opaque) {
				const { shader, pass } = draw.program;
				draw.direct ??= this.#program(shader, true, pass, view.features);
				if (draw.direct.failed) {
					draw.direct = this.#program(shader, true, pass);
				}
				ready &&= draw.direct.pending === undefined;
			}
			view.directReady = ready;
		}
		return view.directReady;
	}

	#collectMultiDraws(view: GlView): void {
		const draws = view.opaque;
		view.multiBatches.clear();

		for (let start = 0; start < draws.length; ) {
			const first = draws[start];
			const geometry = first.primitive.geometry.storage;
			const indexFormat = geometry.source.indexFormat;
			let end = start + 1;

			while (end < draws.length) {
				const next = draws[end];
				const other = next.primitive.geometry.storage;
				if (
					next.program !== first.program ||
					next.primitive.material !== first.primitive.material ||
					next.instances.allocation!.slab !== first.instances.allocation!.slab ||
					other.source.layout !== geometry.source.layout ||
					other.source.indexFormat !== indexFormat ||
					other.vertex.slab !== geometry.vertex.slab ||
					other.index?.slab !== geometry.index?.slab ||
					(other.index?.offset ?? 0) > MAX_MULTI_DRAW_OFFSET
				) {
					break;
				}
				end++;
			}

			if (end - start >= MIN_MULTI_DRAWS && (geometry.index?.offset ?? 0) <= MAX_MULTI_DRAW_OFFSET) {
				const commands = new DrawCommands(end - start);
				for (let index = start; index < end; index++) {
					const { batch, instances, primitive } = draws[index];
					const { vertex, index: indices, source } = primitive.geometry.storage;
					const row = index - start;
					commands.counts[row] =
						primitive.prepared.geometry.indices?.count ??
						primitive.prepared.geometry.vertexCount;
					commands.indexOffsets[row] = indices?.offset ?? 0;
					commands.instances[row] = batch.count;
					commands.baseVertices[row] = vertex.offset / source.layout.buffer.arrayStride;
					commands.baseInstances[row] = instances.allocation!.start;
				}
				view.multiBatches.set(start, commands);
			}
			start = end;
		}
	}

	#drawOpaque(view: GlView, direct: boolean): void {
		if (view.multiBatches.size === 0) {
			for (const { batch, instances, primitive, program, direct: canvasProgram } of view.opaque) {
				this.#drawPrimitive(
					instances.allocation!,
					primitive,
					direct ? canvasProgram! : program,
					0,
					batch.count
				);
			}
			return;
		}

		const gl = this.gl;
		for (let index = 0; index < view.opaque.length; ) {
			const draw = view.opaque[index];
			const program = direct ? draw.direct! : draw.program;
			const commands = view.multiBatches.get(index);
			if (!commands) {
				this.#drawPrimitive(
					draw.instances.allocation!,
					draw.primitive,
					program,
					0,
					draw.batch.count
				);
				index++;
				continue;
			}

			this.#useProgram(program);
			this.#bindMaterial(draw.primitive.material);
			if (this.#boundVao !== this.#multiVao) {
				gl.bindVertexArray(this.#multiVao);
				this.#boundVao = this.#multiVao!;
			}

			const geometry = draw.primitive.geometry.storage;
			for (let location = 0; location < POSITION_LOCATION; location++) {
				gl.disableVertexAttribArray(location);
			}
			this.#bindGeometry(geometry, 0);
			this.#bindInstances(draw.instances.allocation!, 0, !program.shader.translationOnly, true);
			const indexFormat = geometry.source.indexFormat;
			const indexType =
				indexFormat === undefined
					? undefined
					: indexFormat === IndexFormat.Uint16
						? gl.UNSIGNED_SHORT
						: gl.UNSIGNED_INT;
			commands.draw(gl, this.#multiDraw!, indexType);
			index += commands.length;
		}
	}

	#program(
		shader: MeshShader,
		direct = false,
		pass: ShadowPass = ShadowPass.Off,
		features?: ViewFeatures
	): GlProgram {
		const key =
			shader.key |
			(Number(direct) << 19) |
			(pass << SHADOW_PASS_SHIFT) |
			((features?.id ?? 0) << PROFILE_SHIFT);
		const cached = this.#programs.get(key);

		if (cached) {
			return cached;
		}

		const gl = this.gl;
		const { vertex, fragment } = webGlShaders(shader, direct, pass, features);
		const program: GlProgram = { shader, pass, handle: link(gl, vertex, fragment) };
		if (pass !== ShadowPass.Off && !features) {
			this.#bindProgram(program);
			this.#programs.set(key, program);
			return program;
		}
		this.#programs.set(key, program);
		program.pending = this.#finishProgram(program).then(
			() => {
				program.pending = undefined;
				if (features && !direct) {
					this.#programRevision++;
				}
			},
			(error: unknown) => {
				if (features) {
					program.failed = true;
					program.pending = undefined;
					console.warn('Could not specialize a render program', error);
					return;
				}
				if (!this.#disposed) {
					this.#programs.delete(key);
					gl.deleteProgram(program.handle);
				}

				throw error;
			}
		);
		if (direct) {
			void program.pending.catch(() => {
				this.#canvasPathFailed = true;
			});
		}

		return program;
	}

	async #finishProgram(program: GlProgram): Promise<void> {
		const gl = this.gl;
		const { handle } = program;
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

		this.#bindProgram(program);
	}

	#bindProgram(program: GlProgram): void {
		const gl = this.gl;
		const { handle, shader } = program;
		checkLink(gl, handle);
		gl.uniformBlockBinding(handle, gl.getUniformBlockIndex(handle, 'View'), VIEW_BINDING);
		const block = gl.getUniformBlockIndex(handle, 'Draw');
		if (block !== gl.INVALID_INDEX) {
			gl.uniformBlockBinding(handle, block, DRAW_BINDING);
		}
		gl.useProgram(handle);
		this.#boundProgram = undefined;
		if (shader.animated) {
			gl.uniform1i(gl.getUniformLocation(handle, 'boneMap'), BONE_UNIT);
		}

		if (program.pass === ShadowPass.Receive) {
			gl.uniformBlockBinding(handle, gl.getUniformBlockIndex(handle, 'Shadows'), SHADOW_BINDING);
			gl.uniform1i(gl.getUniformLocation(handle, 'shadowMaps'), SHADOW_UNIT);
		}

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
		// Store the same sRGB precision as the direct path while blending in linear color.
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.SRGB8_ALPHA8,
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
			textureMask === 0 && !model.bones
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
		const material = {
			id: this.#nextMaterial++,
			uniform,
			textures,
			bones: model.bones?.texture,
			key,
			references: 1
		};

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

	#createTexture(source: PreparedTexture, srgb: boolean): GlTexture {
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

	#uploadPalette({ width, height, samples }: BakedBones): WebGLTexture {
		assert(
			width <= this.#maxTextureSize && height <= this.#maxTextureSize,
			'Animation exceeds WebGL texture dimensions'
		);

		const gl = this.gl;
		const texture = gl.createTexture();
		assert(texture, 'Could not allocate the animation texture');

		try {
			gl.activeTexture(gl.TEXTURE0 + BONE_UNIT);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, height);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, samples);

			return texture;
		} catch (error) {
			gl.deleteTexture(texture);
			throw error;
		}
	}

	#uploadTexture(source: PreparedTexture, srgb: boolean): WebGLTexture {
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

				if (source.maskCutoff) {
					const mips = takeMaskedMips(image, source.maskCutoff);
					for (let level = 1; level < levels; level++) {
						const { width, height, pixels } = mips[level - 1];
						gl.texImage2D(
							gl.TEXTURE_2D, level, gl.SRGB8_ALPHA8, width, height, 0,
							gl.RGBA, gl.UNSIGNED_BYTE, pixels
						);
					}
				} else if (levels > 1) {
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
		let vao: WebGLVertexArrayObject | null = null;

		try {
			vao = gl.createVertexArray();
			assert(vao, 'Could not allocate a WebGL vertex array');
			gl.bindVertexArray(vao);
			this.#boundVao = undefined;
			this.#bindGeometry(storage, storage.vertex.offset);

			return { vao, storage, row: -1 };
		} catch (error) {
			gl.deleteVertexArray(vao);
			this.#geometryStorage.release(storage);

			throw error;
		}
	}

	#bindGeometry(storage: SharedGeometry<WebGLBuffer>, vertexOffset: number): void {
		const gl = this.gl;
		const {
			vertex,
			index,
			source: { layout }
		} = storage;
		gl.bindBuffer(gl.ARRAY_BUFFER, vertex.slab.buffer);
		for (const { shaderLocation, width, offset } of layout.buffer.attributes) {
			gl.enableVertexAttribArray(shaderLocation);
			if (shaderLocation === MeshAttribute.Joints) {
				gl.vertexAttribIPointer(
					shaderLocation,
					width,
					gl.UNSIGNED_SHORT,
					layout.buffer.arrayStride,
					vertexOffset + offset
				);
				continue;
			}

			gl.vertexAttribPointer(
				shaderLocation,
				width,
				gl.FLOAT,
				false,
				layout.buffer.arrayStride,
				vertexOffset + offset
			);
		}
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index?.slab.buffer ?? null);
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

	#useProgram(program: GlProgram): void {
		const gl = this.gl;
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
	}

	#bindMaterial(material: GlMaterial): void {
		const gl = this.gl;
		if (material.bones) {
			gl.activeTexture(gl.TEXTURE0 + BONE_UNIT);
			gl.bindTexture(gl.TEXTURE_2D, material.bones);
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
	}

	#drawPrimitive(
		allocation: InstanceAllocation<WebGLBuffer>,
		primitive: GlPrimitive,
		program: GlProgram,
		row: number,
		count: number
	): void {
		const gl = this.gl;
		const { geometry, material } = primitive;
		this.#useProgram(program);
		if (this.#boundVao !== geometry.vao) {
			gl.bindVertexArray(geometry.vao);
			this.#boundVao = geometry.vao;
		}

		const attributes = !program.shader.translationOnly;
		const positions = allocation.slab.positions.buffer;
		const first = allocation.start + row;
		if (
			geometry.positions !== positions ||
			geometry.row !== first ||
			geometry.attributes !== attributes
		) {
			this.#bindInstances(allocation, row, attributes);
			geometry.positions = positions;
			geometry.row = first;
			geometry.attributes = attributes;
		}
		this.#bindMaterial(material);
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

	#bindInstances(
		allocation: InstanceAllocation<WebGLBuffer>,
		row: number,
		attributes: boolean,
		slabBase = false
	): void {
		const gl = this.gl;
		const { slab, start } = allocation;
		const first = slabBase ? 0 : start + row;
		const positionStride = INSTANCE_POSITION_FLOATS * FLOAT32_BYTES;
		const { layout } = slab;
		const attributeStride = layout.stride * FLOAT32_BYTES;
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

		if (attributes) {
			gl.bindBuffer(gl.ARRAY_BUFFER, slab.attributes!.buffer);
		}

		if (layout.animation >= 0) {
			const location = MeshAttribute.Animation;
			gl.enableVertexAttribArray(location);
			gl.vertexAttribPointer(
				location,
				3,
				gl.FLOAT,
				false,
				attributeStride,
				first * attributeStride + layout.animation * FLOAT32_BYTES
			);
			gl.vertexAttribDivisor(location, 1);
		}

		for (let i = 0; i < 4; i++) {
			const location = POSITION_LOCATION + i + 1;
			const offset = i === 0 ? layout.rotation : i === 1 ? layout.scale : i === 2 ? layout.tint : layout.receiver;
			if (!attributes || offset < 0) {
				gl.disableVertexAttribArray(location);
				// Disabled attributes are context state. Use an identity quaternion,
				// unit scale or white tint for columns omitted from this stream.
				const value = i === 0 ? 0 : 1;
				gl.vertexAttrib4f(location, value, value, value, 1);
				continue;
			}
			const size = i === 0 ? 4 : i === 1 ? 3 : i === 2 ? layout.tintWidth : 1;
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
export const createWebGl2 = (
	canvas: HTMLCanvasElement,
	options: RenderOptions
): GraphicsBackend => {
	const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
	assert(gl, 'Could not acquire a WebGL2 canvas');

	return new WebGlBackend(gl, options);
};
