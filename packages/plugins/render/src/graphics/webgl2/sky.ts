import { assert } from '@dark-star/ecs';

import type { SkyImage } from '../../loaders/sky';
import type { ViewSky } from '../../scene/view-sky';

import { glSrgb } from './shaders';

const vertex = `#version 300 es
	uniform vec4 sky[3];
	out vec3 ray;

	void main() {
		vec2 xy = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
		ray = sky[2].xyz + xy.x * sky[0].xyz + xy.y * sky[1].xyz;
		gl_Position = vec4(xy, 1.0, 1.0);
	}
`;

// Across the longitude seam the two adjacent UVs can be nearly a full turn
// apart. Wrap their difference so the sampler still selects a fine mip.
const panorama = `
	vec3 dir = normalize(ray);
	float longitude = atan(dir.x, -dir.z + 1e-20);
	vec2 uv = vec2(0.5 + longitude / 6.28318530718, acos(clamp(dir.y, -1.0, 1.0)) / 3.14159265359);
	vec2 dx = dFdx(uv);
	vec2 dy = dFdy(uv);
	dx.x -= round(dx.x);
	dy.x -= round(dy.x);
	vec3 rgb = textureGrad(image, uv, dx, dy).rgb;
`;

const fragment = (cube: boolean): string => `#version 300 es
	precision highp float;
	uniform highp ${cube ? 'samplerCube' : 'sampler2D'} image;
	uniform vec4 sky[3];
	uniform bool direct;
	in vec3 ray;
	out vec4 outColor;
	${glSrgb}

	void main() {
		${cube ? 'vec3 rgb = texture(image, ray).rgb;' : panorama}
		rgb *= sky[0].w;
		outColor = vec4(direct ? encodeSrgb(rgb) : rgb, sky[1].w);
	}
`;

type LinkProgram = (gl: WebGL2RenderingContext, vertex: string, fragment: string) => WebGLProgram;

interface SkyProgram {
	readonly handle: WebGLProgram;
	readonly uniforms: WebGLUniformLocation | null;
	readonly direct: WebGLUniformLocation | null;
}

/**
 * @internal
 *
 * Draws the sky only where the depth buffer still holds its clear value.
 * Each projection compiles on first use and every camera shares the same
 * uploaded texture for a given asset.
 */
export class GlSky implements Disposable {
	readonly #gl: WebGL2RenderingContext;
	readonly #link: LinkProgram;
	readonly #programs: SkyProgram[] = [];
	readonly #textures = new Map<SkyImage, WebGLTexture>();

	public constructor(gl: WebGL2RenderingContext, link: LinkProgram) {
		this.#gl = gl;
		this.#link = link;
	}

	public draw(sky: ViewSky, direct: boolean): void {
		const gl = this.#gl;
		gl.bindVertexArray(null);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindSampler(0, null);
		gl.depthFunc(gl.EQUAL);
		gl.depthMask(false);

		if (sky.blended) {
			gl.enable(gl.BLEND);
			gl.blendFuncSeparate(
				gl.SRC_ALPHA,
				gl.ONE_MINUS_SRC_ALPHA,
				gl.ONE,
				gl.ONE_MINUS_SRC_ALPHA
			);
		}

		try {
			this.#drawLayers(sky, direct);
		} finally {
			gl.disable(gl.BLEND);
			gl.depthMask(true);
			gl.depthFunc(gl.LESS);
		}
	}

	public release(image: SkyImage): void {
		const texture = this.#textures.get(image);
		if (texture) {
			this.#gl.deleteTexture(texture);
			this.#textures.delete(image);
		}
	}

	public [Symbol.dispose](): void {
		for (const program of this.#programs) {
			if (program) {
				this.#gl.deleteProgram(program.handle);
			}
		}

		for (const texture of this.#textures.values()) {
			this.#gl.deleteTexture(texture);
		}
		this.#textures.clear();
	}

	#drawLayers(sky: ViewSky, direct: boolean): void {
		const gl = this.#gl;
		for (let i = sky.count - 1; i >= 0; i--) {
			const { image, data } = sky.layers[i];
			if (!image || image.released) {
				continue;
			}

			const { cube } = image;
			const program = (this.#programs[Number(cube)] ??= this.#program(cube));
			gl.useProgram(program.handle);
			gl.uniform4fv(program.uniforms, data);
			gl.uniform1i(program.direct, Number(direct));

			const target = cube ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D;
			const texture = this.#textures.get(image);
			if (texture) {
				gl.bindTexture(target, texture);
			} else {
				this.#upload(image, target);
			}
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		}
	}

	#program(cube: boolean): SkyProgram {
		const gl = this.#gl;
		const handle = this.#link(gl, vertex, fragment(cube));

		return {
			handle,
			uniforms: gl.getUniformLocation(handle, 'sky[0]'),
			direct: gl.getUniformLocation(handle, 'direct')
		};
	}

	#upload(sky: SkyImage, target: number): void {
		const gl = this.#gl;
		const { cube, images } = sky;
		const limit = gl.getParameter(cube ? gl.MAX_CUBE_MAP_TEXTURE_SIZE : gl.MAX_TEXTURE_SIZE);
		assert(images[0].width <= limit, 'Sky texture exceeds the WebGL2 device limit');
		const texture = gl.createTexture();
		assert(texture, 'Could not allocate a sky texture');

		try {
			gl.bindTexture(target, texture);
			for (let i = 0; i < images.length; i++) {
				const face = cube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + i : target;
				gl.texImage2D(face, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, images[i]);
			}
			gl.texParameteri(target, gl.TEXTURE_WRAP_S, cube ? gl.CLAMP_TO_EDGE : gl.REPEAT);
			gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
			gl.generateMipmap(target);
			this.#textures.set(sky, texture);
		} catch (error) {
			gl.deleteTexture(texture);
			throw error;
		}
	}
}
