import { assert } from '@dark-star/ecs';
import { ParticleBlend } from '@dark-star/graphics';

import { PARTICLE_BYTES, PARTICLE_FLOATS, type ParticlePage } from '../../particles/page';
import { PageStorage, ParticlePass, type ParticleGeometry } from '../../particles/pass';
import type { ParticleRuntime } from '../../particles/runtime';
import { PARTICLE_VERTEX_FLOATS, type ParticleSurface } from '../../particles/visual';
import { SpriteTextures, type TextureStorage } from '../texture-storage';

import { discardFragment, particleFragment, particleMotion, particleVertex } from './particle-shaders';

const MESH_BYTES = PARTICLE_VERTEX_FLOATS * Float32Array.BYTES_PER_ELEMENT;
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

/** WebGL2 retains all particle records on the device. Only layers with stateful forces need two buffers. */
export class GlParticles extends ParticlePass<WebGLBuffer, WebGL2RenderingContext> implements Disposable {
	public simulated = false;
	public readonly textures: SpriteTextures<WebGLTexture>;

	readonly #gl: WebGL2RenderingContext;
	readonly #link: Link;
	readonly #programs: Program[] = [];
	readonly #quad: WebGLVertexArrayObject;
	readonly #mesh: WebGLVertexArrayObject;
	readonly #sampler: WebGLSampler;
	readonly #back = new WeakMap<ParticlePage, WebGLBuffer>();
	#motion?: Program;
	#feedback?: WebGLVertexArrayObject;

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

	/** Reuse GPU allocations until the owning page expires or the asset unloads. */
	public prepare(runtime?: ParticleRuntime): void {
		this.simulated = false;
		this.runtime = runtime;
		this.hasFlat = this.hasSpatial = false;
		if (!runtime) {
			return;
		}
		const gl = this.#gl;
		for (const page of runtime.pages) {
			this.hasFlat ||= page.flat;
			this.hasSpatial ||= !page.flat;
			if (!page.storage) {
				const instances = this.#buffer(page.capacity);
				if (page.program.stateful) {
					this.#back.set(page, this.#buffer(page.capacity));
				}
				page.storage = new PageStorage(instances, this.geometry, page.program.surfaces, (buffer) => {
					gl.deleteBuffer(buffer);
					const back = this.#back.get(page);
					if (back) {
						gl.deleteBuffer(back);
					}
				});
			}
			const storage = page.storage as PageStorage<WebGLBuffer>;
			if (page.program.stateful && page.uploaded > page.first && runtime.delta > 0) {
				this.#advance(page, storage, runtime);
			}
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
		}
		if (this.simulated) {
			gl.disable(gl.RASTERIZER_DISCARD);
			gl.bindVertexArray(null);
		}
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
		this.textures[Symbol.dispose]();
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

	protected submit(
		gl: WebGL2RenderingContext,
		page: ParticlePage,
		instances: WebGLBuffer,
		surface: ParticleSurface,
		mesh?: ParticleGeometry<WebGLBuffer>
	): void {
		const texture = surface.texture && this.textures.get(surface.texture);
		if (surface.texture && !texture) {
			return;
		}
		const key = Number(!!mesh) * 2 + Number(!!texture);
		let slot = this.#programs[key];
		if (!slot) {
			const program = this.#link(gl, particleVertex(!!mesh), particleFragment(!!texture));
			slot = this.#programs[key] = { program, uniforms: gl.getUniformLocation(program, 'u[0]') };
		}
		gl.useProgram(slot.program);
		gl.uniform4fv(slot.uniforms, this.uniforms.data);
		if (texture) {
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.bindSampler(0, this.#sampler);
		}
		const additive = page.program.layer.blend === ParticleBlend.Additive;
		gl.blendFuncSeparate(
			gl.SRC_ALPHA,
			additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA,
			gl.ONE,
			gl.ONE_MINUS_SRC_ALPHA
		);
		gl.bindVertexArray(mesh ? this.#mesh : this.#quad);
		gl.bindBuffer(gl.ARRAY_BUFFER, instances);
		const offset = page.first * PARTICLE_BYTES;
		gl.vertexAttribPointer(0, 4, gl.FLOAT, false, PARTICLE_BYTES, offset);
		gl.vertexAttribPointer(1, 4, gl.FLOAT, false, PARTICLE_BYTES, offset + 16);
		gl.vertexAttribPointer(2, 3, gl.FLOAT, false, PARTICLE_BYTES, offset + 32);
		gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, PARTICLE_BYTES, offset + 44);
		const count = page.end - page.first;
		if (!mesh) {
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
			return;
		}
		gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertices);
		gl.vertexAttribPointer(4, 3, gl.FLOAT, false, MESH_BYTES, 0);
		gl.vertexAttribPointer(5, 2, gl.FLOAT, false, MESH_BYTES, 12);
		gl.vertexAttribPointer(6, 4, gl.FLOAT, false, MESH_BYTES, 20);
		if (mesh.indices) {
			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
			gl.drawElementsInstanced(gl.TRIANGLES, surface.indices!.length, gl.UNSIGNED_INT, 0, count);
		} else {
			gl.drawArraysInstanced(gl.TRIANGLES, 0, surface.vertices!.length / PARTICLE_VERTEX_FLOATS, count);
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

	/** Stream the previous live interval into its matching range in the other buffer. */
	#advance(page: ParticlePage, storage: PageStorage<WebGLBuffer>, runtime: ParticleRuntime): void {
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
		gl.uniform4fv(this.#motion.uniforms, this.uniforms.data);
		gl.bindBuffer(gl.ARRAY_BUFFER, storage.instances);
		gl.vertexAttribPointer(0, 4, gl.FLOAT, false, PARTICLE_BYTES, 0);
		gl.vertexAttribPointer(1, 4, gl.FLOAT, false, PARTICLE_BYTES, 16);
		gl.vertexAttribIPointer(2, 4, gl.UNSIGNED_INT, PARTICLE_BYTES, 32);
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
