import { assert } from '../packages/ecs/dist/esm/index.js';

const vertexSource = `#version 300 es
layout(location=0) in vec3 instance;
out float team;
void main() {
	gl_Position = vec4(instance.xy, 0.0, 1.0);
	gl_PointSize = 3.0;
	team = instance.z;
}`;

const fragmentSource = `#version 300 es
precision mediump float;
in float team;
out vec4 color;
void main() {
	color = vec4(mix(vec3(0.25, 0.85, 1.0), vec3(1.0, 0.3, 0.15), team), 1.0);
}`;

export const createArenaRenderer = (vertices) => {
	if (typeof OffscreenCanvas === 'undefined') {
		return { backend: 'CPU extraction', draw() {}, dispose() {} };
	}

	const canvas = new OffscreenCanvas(1280, 720);
	const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
	assert(gl, 'The arena benchmark requires WebGL 2 in Chromium');

	const compile = (type, source) => {
		const shader = gl.createShader(type);
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		assert(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader));
		return shader;
	};

	const vertex = compile(gl.VERTEX_SHADER, vertexSource);
	const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
	const program = gl.createProgram();
	gl.attachShader(program, vertex);
	gl.attachShader(program, fragment);
	gl.linkProgram(program);
	assert(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program));
	gl.deleteShader(vertex);
	gl.deleteShader(fragment);

	const buffer = gl.createBuffer();
	gl.useProgram(program);
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	gl.bufferData(gl.ARRAY_BUFFER, vertices.byteLength, gl.DYNAMIC_DRAW);
	gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
	gl.enableVertexAttribArray(0);
	gl.viewport(0, 0, canvas.width, canvas.height);
	gl.clearColor(0.02, 0.03, 0.05, 1);

	const debug = gl.getExtension('WEBGL_debug_renderer_info');
	const backend = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
	const pixel = new Uint8Array(4);
	const draw = (count) => {
		gl.clear(gl.COLOR_BUFFER_BIT);
		if (count > 0) {
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices, 0, count * 3);
			gl.drawArrays(gl.POINTS, 0, count);
		}
		// Read back one pixel so the sample includes completion of the offscreen draw.
		gl.readPixels(canvas.width / 2, canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
	};

	return {
		backend,
		draw,
		verify() {
			assert(gl.getError() === gl.NO_ERROR, 'The arena draw generated a WebGL error');
			// Verify that a known center point reaches the framebuffer.
			vertices.set([0, 0, 0]);
			draw(1);
			assert(pixel[2] > 200, 'The WebGL arena renderer did not draw the verification point');
		},
		dispose() {
			gl.deleteBuffer(buffer);
			gl.deleteProgram(program);
			gl.getExtension('WEBGL_lose_context')?.loseContext();
		}
	};
};
