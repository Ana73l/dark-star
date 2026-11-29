import { assert } from '@dark-star/ecs';

import { INSTANCE_FIELDS } from './backend';
import type { DrawBatch, GraphicsBackend } from './backend';

const vertexSource = `#version 300 es
	layout(location = 0) in vec3 aPosition;
	layout(location = 1) in vec3 aColor;
	layout(location = 2) in vec4 aTransform;
	layout(location = 3) in vec4 aStyle;
	uniform vec4 uView[5];
	uniform bool uBillboard;
	out vec3 vColor;
	void main() {
		float c = cos(aTransform.w), s = sin(aTransform.w);
		float cp = cos(aStyle.x), sp = sin(aStyle.x);
		vec3 p = vec3(cp*aPosition.x - sp*aPosition.z, aPosition.y, sp*aPosition.x + cp*aPosition.z);
		vec3 local = vec3(c*p.x - s*p.y, s*p.x + c*p.y, p.z);
		if (uBillboard) {
			local = uView[1].xyz * aPosition.x + uView[2].xyz * aPosition.y;
		}
		vec3 relative = aTransform.xyz + local - uView[0].xyz;
		float depth = dot(relative, uView[3].xyz);
		vec4 projection = uView[4];
		gl_Position = vec4(dot(relative, uView[1].xyz) * projection.x,
			dot(relative, uView[2].xyz) * projection.y,
			depth * (2.0*projection.z - 1.0) - 2.0*projection.w, depth);
		vColor = aColor * aStyle.yzw;
	}
`;
const fragmentSource = `#version 300 es
	precision mediump float;
	in vec3 vColor;
	out vec4 outColor;
	void main() { outColor = vec4(vColor, 1.0); }
`;

type MeshBuffers = {
	vao: WebGLVertexArrayObject;
	vertices: WebGLBuffer;
	instances: WebGLBuffer;
	capacity: number;
};

const shader = (gl: WebGL2RenderingContext, kind: number, source: string): WebGLShader => {
	const result = gl.createShader(kind);
	assert(result, 'Could not create a WebGL2 shader');
	gl.shaderSource(result, source);
	gl.compileShader(result);
	assert(gl.getShaderParameter(result, gl.COMPILE_STATUS), gl.getShaderInfoLog(result) ?? 'Shader compilation failed');

	return result;
};

/** Creates the WebGL2 backend for the shared instanced draw list. */
export const createWebGl2 = (canvas: HTMLCanvasElement, profile = false): GraphicsBackend => {
	const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
	assert(gl, 'WebGL2 is unavailable');
	const program = gl.createProgram();
	assert(program, 'Could not create a WebGL2 program');
	const vertex = shader(gl, gl.VERTEX_SHADER, vertexSource);
	const fragment = shader(gl, gl.FRAGMENT_SHADER, fragmentSource);
	gl.attachShader(program, vertex);
	gl.attachShader(program, fragment);
	gl.linkProgram(program);
	gl.deleteShader(vertex);
	gl.deleteShader(fragment);
	assert(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program) ?? 'Shader linking failed');
	const view = gl.getUniformLocation(program, 'uView[0]');
	const billboard = gl.getUniformLocation(program, 'uBillboard');
	const meshes: MeshBuffers[] = [];
	const timing = profile ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
	const timer = timing && gl.createQuery();
	let pending = false;
	let gpuMilliseconds: number | undefined;

	const createMesh = (data: DrawBatch): MeshBuffers => {
		const vao = gl.createVertexArray();
		const vertices = gl.createBuffer();
		const instances = gl.createBuffer();
		assert(vao && vertices && instances, 'Could not allocate WebGL2 geometry');
		gl.bindVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
		gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);
		for (let attribute = 0; attribute < 2; attribute++) {
			gl.enableVertexAttribArray(attribute);
			gl.vertexAttribPointer(attribute, 3, gl.FLOAT, false, 24, attribute * 12);
		}
		gl.bindBuffer(gl.ARRAY_BUFFER, instances);
		for (let attribute = 2; attribute < 4; attribute++) {
			gl.enableVertexAttribArray(attribute);
			gl.vertexAttribPointer(attribute, 4, gl.FLOAT, false, INSTANCE_FIELDS * 4, (attribute - 2) * 16);
			gl.vertexAttribDivisor(attribute, 1);
		}
		return { vao, vertices, instances, capacity: 0 };
	};

	gl.useProgram(program);
	gl.enable(gl.DEPTH_TEST);
	gl.clearColor(0.045, 0.066, 0.092, 1);

	return {
		name: 'WebGL2',
		get gpuMilliseconds() {
			return gpuMilliseconds;
		},
		draw(frame, batches) {
			for (let index = 0; index < batches.length; index++) {
				const batch = batches[index];
				if (batch.count > 0) {
					const buffers = meshes[index] ??= createMesh(batch);
					gl.bindBuffer(gl.ARRAY_BUFFER, buffers.instances);
					if (buffers.capacity < batch.instances.byteLength) {
						buffers.capacity = batch.instances.byteLength;
						gl.bufferData(gl.ARRAY_BUFFER, buffers.capacity, gl.STREAM_DRAW);
					}
					gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.instances, 0, batch.count * INSTANCE_FIELDS);
				}
			}

			if (timing && timer && pending && gl.getQueryParameter(timer, gl.QUERY_RESULT_AVAILABLE)) {
				if (!gl.getParameter(timing.GPU_DISJOINT_EXT)) {
					gpuMilliseconds = gl.getQueryParameter(timer, gl.QUERY_RESULT) / 1_000_000;
				}
				pending = false;
			}
			const measure = timing && timer && !pending;
			if (measure) {
				gl.beginQuery(timing.TIME_ELAPSED_EXT, timer);
			}
			gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
			gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
			gl.uniform4fv(view, frame);
			for (let index = 0; index < batches.length; index++) {
				const batch = batches[index];
				if (batch.count === 0) {
					continue;
				}
				gl.bindVertexArray(meshes[index].vao);
				gl.uniform1i(billboard, Number(batch.billboard));
				gl.drawArraysInstanced(gl.TRIANGLES, 0, batch.vertices.length / 6, batch.count);
			}
			if (measure) {
				gl.endQuery(timing.TIME_ELAPSED_EXT);
				pending = true;
			}
		},
		dispose() {
			for (const buffers of meshes) {
				if (buffers) {
					gl.deleteVertexArray(buffers.vao);
					gl.deleteBuffer(buffers.vertices);
					gl.deleteBuffer(buffers.instances);
				}
			}
			gl.deleteProgram(program);
			gl.deleteQuery(timer);
		}
	};
};
