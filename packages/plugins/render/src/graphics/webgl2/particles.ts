import { assert } from '@dark-star/ecs';

import { ParticleFeature as Feature, particleFeatures } from '../../particles/features';
import { advanceOrdered, ParticleOrder } from '../../particles/order';
import {
	APPEARANCE_OFFSET,
	PARTICLE_BYTES,
	PARTICLE_FLOATS,
	TINT_OFFSET,
	VELOCITY_OFFSET,
	type ParticlePage
} from '../../particles/page';
import { PageStorage, ParticlePass, type ParticleGeometry } from '../../particles/pass';
import type { ParticleRuntime } from '../../particles/runtime';
import {
	PARTICLE_COLOR_OFFSET,
	PARTICLE_UV_OFFSET,
	PARTICLE_VERTEX_BYTES,
	PARTICLE_VERTEX_FLOATS,
	type ParticleSurface
} from '../../particles/visual';
import type { ViewFrame } from '../frame';
import { SpriteTextures, type TextureStorage } from '../texture-storage';

import {
	discardFragment,
	particleFragment,
	particleMotion,
	particleVertex
} from './particle-shaders';
import { SHADOW_BINDING, SHADOW_UNIT } from './shadow-map';

// Material slots, the shadow array and the bone texture occupy units 0 through 6.
const DEPTH_UNIT = 7;
const INSTANCE_ATTRIBUTES = 4;
const MESH_ATTRIBUTES = 3;

interface Program {
	readonly program: WebGLProgram;
	readonly uniforms: WebGLUniformLocation | null;
}

type Link = (
	gl: WebGL2RenderingContext,
	vertex: string,
	fragment: string,
	outputs?: string[]
) => WebGLProgram;

/**
 * @internal
 *
 * Draws 2D and 3D particle pages with WebGL2 instancing.
 *
 * @remarks
 * Unsorted layers retain launch records on the device. Sorted layers keep a CPU copy so each
 * camera can reorder particles across page boundaries without a GPU readback.
 */
export class GlParticles
	extends ParticlePass<WebGLBuffer, WebGL2RenderingContext>
	implements Disposable
{
	public readonly textures: SpriteTextures<WebGLTexture>;

	public simulated = false;

	readonly #gl: WebGL2RenderingContext;
	readonly #link: Link;
	readonly #programs: Program[] = [];
	readonly #quad: WebGLVertexArrayObject;
	readonly #mesh: WebGLVertexArrayObject;
	readonly #sampler: WebGLSampler;
	readonly #back = new WeakMap<ParticlePage, WebGLBuffer>();

	#depth?: WebGLTexture;
	#target?: WebGLFramebuffer;
	#width = 0;
	#height = 0;
	#motion?: Program;
	#feedback?: WebGLVertexArrayObject;
	#order?: ParticleOrder;

	public constructor(
		gl: WebGL2RenderingContext,
		link: Link,
		storage: TextureStorage<WebGLTexture>,
		limit: number
	) {
		super();
		this.#gl = gl;
		this.#link = link;
		this.textures = new SpriteTextures(storage, limit);
		this.#quad = this.#layout(false);
		this.#mesh = this.#layout(true);
		gl.bindVertexArray(null);

		const sampler = gl.createSampler();
		assert(sampler, 'Could not allocate a particle sampler');
		this.#sampler = sampler;
		gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	}

	/**
	 * Uploads new particles and advances stateful layers once before rendering any cameras.
	 *
	 * @remarks
	 * Transform feedback integrates unsorted layers into a second buffer. Ordered layers use
	 * the same forces on the CPU so the depth sort sees the updated positions.
	 */
	public prepare(runtime?: ParticleRuntime): void {
		this.simulated = false;
		this.runtime = runtime;
		this.hasFlat = this.hasSpatial = this.hasSoft = false;

		if (!runtime) {
			return;
		}

		const gl = this.#gl;

		for (const page of runtime.pages) {
			this.hasFlat ||= page.flat;
			this.hasSpatial ||= !page.flat;
			this.hasSoft ||= !page.flat && !!page.program.layer.softDistance;

			if (!page.storage) {
				const instances = this.#buffer(page.capacity);

				if (page.program.stateful && !page.sorted) {
					this.#back.set(page, this.#buffer(page.capacity));
				}

				page.storage = new PageStorage(
					instances,
					this.geometry,
					page.program.surfaces,
					(buffer) => {
						gl.deleteBuffer(buffer);

						const back = this.#back.get(page);

						if (back) {
							gl.deleteBuffer(back);
						}
					}
				);
			}

			if (page.sorted) {
				if (page.program.stateful && runtime.delta > 0) {
					advanceOrdered(page, runtime);
				}

				continue;
			}

			const storage = page.storage as PageStorage<WebGLBuffer>;

			if (page.uploaded < page.end) {
				gl.bindBuffer(gl.ARRAY_BUFFER, storage.instances);
				gl.bufferSubData(
					gl.ARRAY_BUFFER,
					page.uploaded * PARTICLE_BYTES,
					page.staging,
					0,
					(page.end - page.uploaded) * PARTICLE_FLOATS
				);
				page.uploaded = page.end;
			}

			if (page.program.stateful && page.uploaded > page.first && runtime.delta > 0) {
				this.#advance(page, storage, runtime);
			}
		}

		if (this.simulated) {
			gl.disable(gl.RASTERIZER_DISCARD);
			gl.bindVertexArray(null);
		}
	}

	/**
	 * Copies the opaque depth buffer for soft particles in the current viewport.
	 *
	 * @remarks
	 * Sampling from the copy avoids reading a texture while it is attached to the active
	 * framebuffer. The texture can be reused until the viewport changes size.
	 */
	public captureDepth(source: WebGLFramebuffer, width: number, height: number): void {
		const gl = this.#gl;
		this.#depth ??= gl.createTexture();
		this.#target ??= gl.createFramebuffer();
		assert(this.#depth && this.#target, 'Could not allocate particle depth storage');
		gl.activeTexture(gl.TEXTURE0 + DEPTH_UNIT);
		gl.bindTexture(gl.TEXTURE_2D, this.#depth);
		gl.bindSampler(DEPTH_UNIT, null);
		gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.#target);

		if (width !== this.#width || height !== this.#height) {
			this.#width = width;
			this.#height = height;
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				gl.DEPTH_COMPONENT24,
				width,
				height,
				0,
				gl.DEPTH_COMPONENT,
				gl.UNSIGNED_INT,
				null
			);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			gl.framebufferTexture2D(
				gl.DRAW_FRAMEBUFFER,
				gl.DEPTH_ATTACHMENT,
				gl.TEXTURE_2D,
				this.#depth,
				0
			);
			gl.drawBuffers([gl.NONE]);
		}

		gl.blitFramebuffer(
			0,
			0,
			width,
			height,
			0,
			0,
			width,
			height,
			gl.DEPTH_BUFFER_BIT,
			gl.NEAREST
		);
		gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, source);
		gl.activeTexture(gl.TEXTURE0);
	}

	public [Symbol.dispose](): void {
		const gl = this.#gl;

		for (const slot of this.#programs) {
			if (slot) {
				gl.deleteProgram(slot.program);
			}
		}

		if (this.#feedback && this.#motion) {
			gl.deleteVertexArray(this.#feedback);
			gl.deleteProgram(this.#motion.program);
		}

		gl.deleteVertexArray(this.#quad);
		gl.deleteVertexArray(this.#mesh);
		gl.deleteSampler(this.#sampler);
		gl.deleteTexture(this.#depth ?? null);
		gl.deleteFramebuffer(this.#target ?? null);
		this.textures[Symbol.dispose]();
	}

	/**
	 * Sorts visible records across pages and uploads the result in page-sized ranges.
	 *
	 * @remarks
	 * The source records remain in birth order so other cameras can build their own order and
	 * the runtime can still retire consecutive groups.
	 */
	protected drawOrdered(
		gl: WebGL2RenderingContext,
		view: ViewFrame,
		runtime: ParticleRuntime,
		start: number,
		end: number
	): void {
		const order = (this.#order ??= new ParticleOrder());
		const pages = runtime.pages;
		const total = order.sort(pages, start, end, view, runtime.now);
		let base = 0;

		for (let i = start; base < total; i++) {
			const page = pages[i];
			const count = Math.min(page.capacity, total - base);
			const records = order.gather(pages, base, count, runtime.now);
			const storage = page.storage as PageStorage<WebGLBuffer>;
			gl.bindBuffer(gl.ARRAY_BUFFER, storage.instances);
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, records, 0, count * PARTICLE_FLOATS);
			this.uniforms.layer(page, runtime);
			this.submitPage(gl, page, storage.instances, 0, count);
			base += count;
		}
	}

	protected createGeometry(
		points: Float32Array<ArrayBuffer>,
		elements?: Uint32Array<ArrayBuffer>
	): ParticleGeometry<WebGLBuffer> {
		const gl = this.#gl;
		const vertices = gl.createBuffer();
		assert(vertices, 'Could not allocate particle mesh vertices');
		gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
		gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);

		let indices: WebGLBuffer | undefined;

		if (elements) {
			const buffer = gl.createBuffer();
			assert(buffer, 'Could not allocate particle mesh indices');
			indices = buffer;
			gl.bindVertexArray(this.#mesh);
			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
			gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, elements, gl.STATIC_DRAW);
		}

		return {
			vertices,
			indices,
			refs: 0,
			[Symbol.dispose]() {
				gl.deleteBuffer(vertices);

				if (indices) {
					gl.deleteBuffer(indices);
				}
			}
		};
	}

	/**
	 * Binds the shader variant, particle attributes and optional mesh for one instanced draw.
	 */
	protected submit(
		gl: WebGL2RenderingContext,
		page: ParticlePage,
		instances: WebGLBuffer,
		first: number,
		count: number,
		surface: ParticleSurface,
		mesh?: ParticleGeometry<WebGLBuffer>
	): void {
		const texture = surface.texture && this.textures.get(surface.texture);

		if (surface.texture && !texture) {
			return;
		}

		const key = particleFeatures(page, this.camera, !!mesh, !!texture);
		let slot = this.#programs[key];

		if (!slot) {
			const program = this.#link(gl, particleVertex(key), particleFragment(key));
			gl.useProgram(program);

			if (key & Feature.Shadow) {
				gl.uniformBlockBinding(
					program,
					gl.getUniformBlockIndex(program, 'Shadows'),
					SHADOW_BINDING
				);
				gl.uniform1i(gl.getUniformLocation(program, 'shadowMaps'), SHADOW_UNIT);
			}

			if (key & Feature.Soft) {
				gl.uniform1i(gl.getUniformLocation(program, 'sceneDepth'), DEPTH_UNIT);
			}

			slot = this.#programs[key] = {
				program,
				uniforms: gl.getUniformLocation(program, 'u[0]')
			};
		}

		gl.useProgram(slot.program);
		gl.uniform4fv(
			slot.uniforms,
			key & Feature.Gradient ? this.uniforms.data : this.uniforms.base
		);

		if (texture) {
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.bindSampler(0, this.#sampler);
		}

		const additive = key & Feature.Additive;
		gl.blendFuncSeparate(
			gl.SRC_ALPHA,
			additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA,
			gl.ONE,
			gl.ONE_MINUS_SRC_ALPHA
		);
		gl.bindVertexArray(mesh ? this.#mesh : this.#quad);
		gl.bindBuffer(gl.ARRAY_BUFFER, instances);

		const offset = first * PARTICLE_BYTES;
		gl.vertexAttribPointer(0, 4, gl.FLOAT, false, PARTICLE_BYTES, offset);
		gl.vertexAttribPointer(1, 4, gl.FLOAT, false, PARTICLE_BYTES, offset + VELOCITY_OFFSET);
		gl.vertexAttribPointer(2, 3, gl.FLOAT, false, PARTICLE_BYTES, offset + APPEARANCE_OFFSET);
		gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, PARTICLE_BYTES, offset + TINT_OFFSET);

		if (!mesh) {
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
			return;
		}

		gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertices);
		gl.vertexAttribPointer(4, 3, gl.FLOAT, false, PARTICLE_VERTEX_BYTES, 0);
		gl.vertexAttribPointer(5, 2, gl.FLOAT, false, PARTICLE_VERTEX_BYTES, PARTICLE_UV_OFFSET);
		gl.vertexAttribPointer(6, 4, gl.FLOAT, false, PARTICLE_VERTEX_BYTES, PARTICLE_COLOR_OFFSET);

		if (mesh.indices) {
			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
			gl.drawElementsInstanced(
				gl.TRIANGLES,
				surface.indices!.length,
				gl.UNSIGNED_INT,
				0,
				count
			);
		} else {
			gl.drawArraysInstanced(
				gl.TRIANGLES,
				0,
				surface.vertices!.length / PARTICLE_VERTEX_FLOATS,
				count
			);
		}
	}

	#buffer(capacity: number): WebGLBuffer {
		const gl = this.#gl;
		const buffer = gl.createBuffer();
		assert(buffer, 'Could not allocate a particle buffer');
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);

		// Retain the records on the device across draws and transform feedback passes.
		gl.bufferData(gl.ARRAY_BUFFER, capacity * PARTICLE_BYTES, gl.DYNAMIC_COPY);

		return buffer;
	}

	/**
	 * Integrates the occupied range into the corresponding rows of the alternate buffer.
	 *
	 * @remarks
	 * The two buffers exchange roles after transform feedback completes. The next upload can
	 * append births at their original offsets without copying retired rows.
	 */
	#advance(
		page: ParticlePage,
		storage: PageStorage<WebGLBuffer>,
		runtime: ParticleRuntime
	): void {
		const gl = this.#gl;

		if (!this.#motion) {
			const program = this.#link(gl, particleMotion, discardFragment, [
				'nextPosition',
				'nextVelocity',
				'nextAppearance'
			]);
			const vao = gl.createVertexArray();
			assert(vao, 'Could not allocate a particle update layout');
			gl.bindVertexArray(vao);
			gl.enableVertexAttribArray(0);
			gl.enableVertexAttribArray(1);
			gl.enableVertexAttribArray(2);
			this.#feedback = vao;
			this.#motion = { program, uniforms: gl.getUniformLocation(program, 'u[0]') };
		}

		if (!this.simulated) {
			this.simulated = true;
			gl.useProgram(this.#motion.program);
			gl.enable(gl.RASTERIZER_DISCARD);
			gl.bindVertexArray(this.#feedback!);
		}

		const output = this.#back.get(page)!;
		const count = page.uploaded - page.first;
		this.uniforms.motion(page, runtime);
		gl.uniform4fv(this.#motion.uniforms, this.uniforms.simulation);
		gl.bindBuffer(gl.ARRAY_BUFFER, storage.instances);
		gl.vertexAttribPointer(0, 4, gl.FLOAT, false, PARTICLE_BYTES, 0);
		gl.vertexAttribPointer(1, 4, gl.FLOAT, false, PARTICLE_BYTES, VELOCITY_OFFSET);
		gl.vertexAttribIPointer(2, 4, gl.UNSIGNED_INT, PARTICLE_BYTES, APPEARANCE_OFFSET);
		gl.bindBufferRange(
			gl.TRANSFORM_FEEDBACK_BUFFER,
			0,
			output,
			page.first * PARTICLE_BYTES,
			count * PARTICLE_BYTES
		);
		gl.beginTransformFeedback(gl.POINTS);
		gl.drawArrays(gl.POINTS, page.first, count);
		gl.endTransformFeedback();
		gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
		this.#back.set(page, storage.instances);
		storage.instances = output;
	}

	/**
	 * Creates a vertex array with per-instance launch records and optional per-vertex mesh
	 * attributes.
	 */
	#layout(mesh: boolean): WebGLVertexArrayObject {
		const gl = this.#gl;
		const vao = gl.createVertexArray();
		assert(vao, 'Could not allocate a particle vertex layout');
		gl.bindVertexArray(vao);

		const attributes = INSTANCE_ATTRIBUTES + (mesh ? MESH_ATTRIBUTES : 0);

		for (let i = 0; i < attributes; i++) {
			gl.enableVertexAttribArray(i);
			gl.vertexAttribDivisor(i, i < INSTANCE_ATTRIBUTES ? 1 : 0);
		}

		return vao;
	}
}
