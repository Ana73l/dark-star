import { assert } from '@dark-star/ecs';

import { SHADOW_FLOATS, type DirectionalShadows } from '../../shadows/directional-shadows';
import type { InstanceArena } from '../instance-arena';
import { ShadowDraws } from '../shadow-draws';

export const SHADOW_UNIT = 5;
export const SHADOW_BINDING = 2;

/** Depth-only array with one framebuffer attachment per active light slice. */
export class GlShadowMap<Model> extends ShadowDraws<WebGLBuffer, Model> {
	readonly #texture: WebGLTexture;
	readonly #fixed: { buffer: WebGLRenderbuffer; target: WebGLFramebuffer; valid: boolean }[] = [];
	readonly #framebuffer: WebGLFramebuffer;
	readonly #uniform: WebGLBuffer;

	public constructor(
		private readonly gl: WebGL2RenderingContext,
		shadows: DirectionalShadows,
		arena: InstanceArena<WebGLBuffer>
	) {
		super(shadows, arena);
		const texture = gl.createTexture();
		const framebuffer = gl.createFramebuffer();
		const uniform = gl.createBuffer();
		assert(texture && framebuffer && uniform, 'Could not allocate WebGL shadow resources');
		this.#texture = texture;
		this.#framebuffer = framebuffer;
		this.#uniform = uniform;
		gl.bindBuffer(gl.UNIFORM_BUFFER, uniform);
		gl.bufferData(
			gl.UNIFORM_BUFFER,
			SHADOW_FLOATS * Float32Array.BYTES_PER_ELEMENT,
			gl.DYNAMIC_DRAW
		);
		gl.activeTexture(gl.TEXTURE0 + SHADOW_UNIT);
		const target = gl.TEXTURE_2D_ARRAY;
		gl.bindTexture(target, texture);
		gl.texStorage3D(target, 1, gl.DEPTH_COMPONENT24, this.size, this.size, this.count);
		gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
		gl.texParameteri(target, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		gl.drawBuffers([gl.NONE]);
		gl.readBuffer(gl.NONE);
	}

	/** Return true when the attachment already contains the previous static depth. */
	public begin(layer: number, cache: boolean, retain: boolean): boolean {
		const gl = this.gl;
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
		gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this.#texture, 0, layer);
		gl.viewport(0, 0, this.size, this.size);
		const fixed = this.#fixed[layer];
		if (!retain && cache && fixed?.valid) {
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fixed.target);
			this.#copyDepth();
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.#framebuffer);
			return true;
		}
		if (fixed) {
			fixed.valid = false;
		}
		if (!retain) {
			gl.clear(gl.DEPTH_BUFFER_BIT);
		}

		return retain;
	}

	/** Copy before drawing the moving layer so old moving silhouettes never persist. */
	public store(layer: number): void {
		const gl = this.gl;
		let fixed = this.#fixed[layer];
		if (!fixed) {
			const buffer = gl.createRenderbuffer();
			const target = gl.createFramebuffer();
			assert(buffer && target, 'Could not allocate static shadow depth');
			gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
			gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, this.size, this.size);
			gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
			gl.framebufferRenderbuffer(
				gl.DRAW_FRAMEBUFFER,
				gl.DEPTH_ATTACHMENT,
				gl.RENDERBUFFER,
				buffer
			);
			gl.drawBuffers([gl.NONE]);
			this.#fixed[layer] = fixed = { buffer, target, valid: false };
		} else {
			gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fixed.target);
		}
		this.#copyDepth();
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.#framebuffer);
		fixed.valid = true;
	}

	#copyDepth(): void {
		const gl = this.gl;
		const size = this.size;
		gl.blitFramebuffer(0, 0, size, size, 0, 0, size, size, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
	}

	public bind(shadows: DirectionalShadows): void {
		const gl = this.gl;
		gl.activeTexture(gl.TEXTURE0 + SHADOW_UNIT);
		gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.#texture);
		gl.bindBufferBase(gl.UNIFORM_BUFFER, SHADOW_BINDING, this.#uniform);
		gl.bufferSubData(gl.UNIFORM_BUFFER, 0, shadows.uniforms);
	}

	public override clear(): void {
		super.clear();
		for (const fixed of this.#fixed) {
			if (fixed) {
				this.gl.deleteRenderbuffer(fixed.buffer);
				this.gl.deleteFramebuffer(fixed.target);
			}
		}
		this.gl.deleteBuffer(this.#uniform);
		this.gl.deleteFramebuffer(this.#framebuffer);
		this.gl.deleteTexture(this.#texture);
	}
}
