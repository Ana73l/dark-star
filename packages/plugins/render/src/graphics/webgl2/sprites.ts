import { assert } from '@dark-star/ecs';

import {
	SPRITE_ATTRIBUTES,
	SPRITE_FLOATS,
	SPRITE_STRIDE,
	type SpriteBatches
} from '../../scene/sprite-batches';
import { SpriteTextures, type TextureStorage } from '../texture-storage';

export const glSpriteVertex = `#version 300 es
	layout(location = 0) in vec4 originRight;
	layout(location = 1) in vec2 down;
	layout(location = 2) in vec4 region;
	layout(location = 3) in vec4 color;
	out vec2 uv;
	out vec4 tint;

	void main() {
		vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
		vec2 position = originRight.xy + corner.x * originRight.zw + corner.y * down;
		gl_Position = vec4(position, 0.0, 1.0);
		uv = region.xy + corner * region.zw;
		tint = color;
	}
`;

export const glSpriteFragment = `#version 300 es
	precision highp float;
	uniform highp sampler2D sheet;
	in vec2 uv;
	in vec4 tint;
	out vec4 outColor;

	void main() {
		outColor = texture(sheet, uv) * tint;
	}
`;

/** One instance stream and a vertex-ID triangle strip for every sprite sheet. */
export class GlSprites implements Disposable {
	public readonly textures: SpriteTextures<WebGLTexture>;

	readonly #vao: WebGLVertexArrayObject;
	readonly #buffer: WebGLBuffer;
	readonly #sampler: WebGLSampler;
	#capacity = 0;

	public constructor(
		private readonly gl: WebGL2RenderingContext,
		private readonly program: WebGLProgram,
		storage: TextureStorage<WebGLTexture>,
		limit: number
	) {
		this.textures = new SpriteTextures(storage, limit);
		const vao = gl.createVertexArray();
		const buffer = gl.createBuffer();
		const sampler = gl.createSampler();
		assert(vao && buffer && sampler, 'Could not allocate WebGL sprite resources');

		this.#vao = vao;
		this.#buffer = buffer;
		this.#sampler = sampler;
		gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

		gl.bindVertexArray(vao);
		for (let slot = 0; slot < SPRITE_ATTRIBUTES.length; slot++) {
			gl.enableVertexAttribArray(slot);
			gl.vertexAttribDivisor(slot, 1);
		}
	}

	public draw(sprites: SpriteBatches, height: number): void {
		const gl = this.gl;
		gl.disable(gl.DEPTH_TEST);
		gl.enable(gl.BLEND);
		gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
		gl.useProgram(this.program);
		gl.bindVertexArray(this.#vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
		if (this.#capacity < sprites.data.byteLength) {
			this.#capacity = sprites.data.byteLength;
			gl.bufferData(gl.ARRAY_BUFFER, this.#capacity, gl.DYNAMIC_DRAW);
		}
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, sprites.data, 0, sprites.count * SPRITE_FLOATS);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindSampler(0, this.#sampler);

		for (const { view, texture, first, count } of sprites.runs) {
			const image = this.textures.get(texture);
			if (!image) {
				continue;
			}
			gl.viewport(view.x, height - view.y - view.height, view.width, view.height);
			gl.bindTexture(gl.TEXTURE_2D, image);

			const offset = first * SPRITE_STRIDE;
			for (let slot = 0; slot < SPRITE_ATTRIBUTES.length; slot++) {
				const attribute = SPRITE_ATTRIBUTES[slot];
				const start = offset + attribute.offset * Float32Array.BYTES_PER_ELEMENT;
				gl.vertexAttribPointer(slot, attribute.size, gl.FLOAT, false, SPRITE_STRIDE, start);
			}
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
		}
		gl.disable(gl.BLEND);
	}

	public [Symbol.dispose](): void {
		this.textures[Symbol.dispose]();
		this.gl.deleteVertexArray(this.#vao);
		this.gl.deleteBuffer(this.#buffer);
		this.gl.deleteSampler(this.#sampler);
		this.gl.deleteProgram(this.program);
	}
}
