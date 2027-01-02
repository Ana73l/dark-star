import { ParticleFeature as Feature } from '../../particles/features';
import { DIRECTION_CENTER, DIRECTION_RADIX } from '../../particles/ribbons';
import { GRADIENT_SLOTS, Slot, UNIFORM_SLOTS } from '../../particles/uniforms';

import { environmentShader } from './environment';
import { orderedAttributes, orderedBindings, particleRecord } from './particle-order-shaders';
import { shadows, viewUniforms } from './shaders';

export const WORKGROUP_SIZE = 128;

const uniforms = (slots: number): string =>
	`@group(0) @binding(0) var<uniform> u: array<vec4f, ${slots}>;`;

/**
 * @internal
 *
 * Advances the active range of a stateful layer in its storage buffer.
 *
 * @remarks
 * A particle born during this tick integrates only the remaining fraction of the step. Threads
 * outside the occupied range and records past their lifetime leave the buffer untouched.
 */
export const simulateParticles = `
${uniforms(Slot.Simulation + 1)}
${particleRecord}
@group(0) @binding(1) var<storage, read_write> particles: array<Record>;

@compute @workgroup_size(${WORKGROUP_SIZE})
fn simulate(@builtin(global_invocation_id) id: vec3u) {
	let bounds = u[${Slot.Simulation}];
	let i = id.x + u32(bounds.y);

	if (i >= u32(bounds.z)) {
		return;
	}

	let p = particles[i].position;
	let v = particles[i].velocity;
	let time = u[${Slot.Time}];
	let dt = min(time.y, time.x - p.w);

	if (dt <= 0.0 || time.x - p.w >= v.w) {
		return;
	}

	let gravity = u[${Slot.Acceleration}];
	let noise = u[${Slot.Noise}];
	let field = u[${Slot.Field}];
	var a = gravity.xyz;

	if (field.w != 0.0) {
		let d = field.xyz - p.xyz;
		a += d * (field.w / (dot(d,d) + bounds.x));
	}

	if (noise.x != 0.0) {
		a += noise.x * sin(p.yzx * noise.y + vec3f(noise.w));
	}

	if (bounds.w != 0.0) {
		a.z = 0.0;
	}

	let next = (v.xyz + a * dt) / (1.0 + gravity.w * dt);
	particles[i].velocity = vec4f(next, v.w);
	particles[i].position = vec4f(p.xyz + next * dt, p.w);
}`;

const sampleGradient = `
fn gradientColor(t: f32) -> vec4f {
	let count = u32(u[${Slot.Lengths}].w);
	var previous = u[${Slot.Gradient + 1}];
	var start = 0.0;

	for (var i = 1u; i < count; i++) {
		let k = ${Slot.Gradient}u + 2u * i;
		let end = u[k].x;
		let color = u[k + 1u];

		if (t <= end) {
			return mix(previous, color, (t - start) / (end - start));
		}
		start = end;
		previous = color;
	}

	return previous;
}`;

// Project the current velocity onto this camera's billboard plane. Keep
// authored rotation at rest and when motion points directly at the camera.
const velocityBillboard = `
	var v = velocity.xyz;

	if (u[${Slot.Lengths}].z == 0.0) {
		v += age * u[${Slot.Acceleration}].xyz;
	}
	v = (local * vec4f(v, 0.0)).xyz;
	let projected = vec2f(dot(v, u[${Slot.Right}].xyz), dot(v, u[${Slot.Up}].xyz));
	let speed = length(projected);
	let params = u[${Slot.Simulation}];
	var xy = rotation * ((corner - pivot.xy) * vec2f(size, -(pivot.z * size + params.z * speed)));

	if (params.y != 0.0 && speed > 0.000001) {
		let axis = projected / speed;
		xy = mat2x2f(axis.y, -axis.x, axis.x, axis.y) * xy;
	}`;

/**
 * Expands a ribbon segment in the current camera plane using the tangents stored at its
 * endpoints.
 *
 * @remarks
 * Adjacent quads share the tangent at their common knot. As the older endpoint expires, the
 * shader shortens the segment instead of removing the entire quad at once.
 */
const ribbonVertex = (gradient: boolean): string => `
	let side = f32(id & 1u);
	let head = id >= 2u;
	let clock = u[${Slot.Time}].xy;
	let ages = (vec2f(clock.x) - vec2f(birth.w, velocity.w)) * clock.y;

	if (ages.y >= 1.0) {
		out.position = vec4f(2.0, 2.0, 2.0, 1.0);
		return out;
	}

	let point = select(birth, velocity, head);
	let age = select(ages.x, ages.y, head);
	let fraction = clamp((age - 1.0) / max(age - ages.y, 1e-8), 0.0, 1.0);
	let t = clamp(age, 0.0, 1.0);
	let code = u32(select(spin.x, spin.y, head));
	const radix = ${DIRECTION_RADIX}u;
	let tangent = vec3f(f32(code % radix), f32((code / radix) % radix), f32(code / (radix * radix))) - vec3f(${DIRECTION_CENTER}.0);
	let right = u[${Slot.Right}].xyz;
	let up = u[${Slot.Up}].xyz;
	let axis = vec2f(-dot(tangent, up), dot(tangent, right));
	let radius = (0.5 - side) * curve(t, 0u) * spin.z;
	let offset = axis * (radius * inverseSqrt(max(dot(axis, axis), 1e-8)));
	let center = mix(point.xyz, velocity.xyz, fraction) + offset.x * right + offset.y * up;
	let region = u[${Slot.Region}];
	out.uv = region.xy + vec2f(t, side) * region.zw;
	out.color = tint * u[${Slot.Color}] * vec4f(1.0, 1.0, 1.0, curve(t, 1u))${gradient ? ' * gradientColor(t)' : ''};`;

/**
 * @internal
 *
 * Builds the WGSL stages and resource bindings for a single particle pipeline.
 *
 * @remarks
 * Ordered layers fetch records by sorted index. Other layers receive the same attributes from
 * the instance buffer. Both paths use the same lifetime curves, material features and camera
 * transform.
 */
export const particleShader = (key: number): string => {
	const mesh = !!(key & Feature.Mesh);
	const ordered = !!(key & Feature.Ordered);
	const gradient = !!(key & Feature.Gradient);
	const oriented = !!(key & Feature.Oriented);
	const world = !!(key & (Feature.Fog | Feature.Shadow));
	const textured = !!(key & Feature.Texture);
	const soft = !!(key & Feature.Soft);
	const fog = !!(key & Feature.Fog);
	const shadow = !!(key & Feature.Shadow);
	const additive = !!(key & Feature.Additive);

	return `
${world ? viewUniforms(1) : ''}
${shadow ? shadows() : ''}
${fog ? environmentShader(undefined, additive) : ''}
${soft ? '@group(0) @binding(3) var sceneDepth: texture_depth_2d;' : ''}
${uniforms(gradient ? GRADIENT_SLOTS : UNIFORM_SLOTS)}
${ordered ? orderedBindings : ''}
${
	textured
		? `
@group(0) @binding(1) var image: texture_2d<f32>;
@group(0) @binding(2) var linearSampler: sampler;`
		: ''
}

struct Vertex {
	@builtin(position) position: vec4f,
	@location(0) uv: vec2f,
	@location(1) color: vec4f,
	${world ? '@location(2) world: vec3f,' : ''}
}

fn curve(t: f32, channel: u32) -> f32 {
	let count = u32(u[${Slot.Lengths}][channel]);
	let offset = channel * 2u;

	if (count == 2u) {
		return mix(u[${Slot.Keys}][offset + 1u], u[${Slot.Keys + 1}][offset + 1u], t);
	}

	var previous = u[${Slot.Keys}];

	for (var i = 1u; i < count; i++) {
		let key = u[${Slot.Keys}u + i];

		if (t <= key[offset]) {
			let f = (t - previous[offset]) / (key[offset] - previous[offset]);
			return mix(previous[offset + 1u], key[offset + 1u], f);
		}

		previous = key;
	}

	return previous[offset + 1u];
}

${gradient ? sampleGradient : ''}
@vertex fn vertex(
	${
		ordered
			? '@builtin(instance_index) instance: u32,'
			: `@location(0) birth: vec4f,
	@location(1) velocity: vec4f,
	@location(2) spin: vec3f,
	@location(3) tint: vec4f,`
	}
	${
		mesh
			? '@location(4) point: vec3f, @location(5) uv: vec2f, @location(6) color: vec4f'
			: '@builtin(vertex_index) id: u32'
	}
) -> Vertex {
	var out: Vertex;
	${
		key & Feature.Ribbon
			? ribbonVertex(gradient)
			: `
	${ordered ? orderedAttributes : ''}
	let clock = u[${Slot.Time}];
	let age = max(0.0, ${ordered ? 'page.time' : 'clock.x'} - birth.w);

	if (age >= velocity.w) {
		out.position = vec4f(2.0, 2.0, 2.0, 1.0);
		return out;
	}

	let t = age / velocity.w;
	let size = curve(t, 0u) * spin.z * u[${Slot.Right}].w;
	let angle = spin.x + spin.y * age + u[${Slot.Up}].w;
	let c = cos(angle);
	let s = sin(angle);
	let rotation = mat2x2f(c, s, -s, c);
	var p = birth.xyz;

	if (u[${Slot.Lengths}].z == 0.0) {
		p += age * (velocity.xyz + 0.5 * age * u[${Slot.Acceleration}].xyz);
	}

	let local = mat4x4f(u[4],u[5],u[6],u[7]);
	var center = (local * vec4f(p, 1.0)).xyz;
	out.color = tint * u[${Slot.Color}] * vec4f(1.0, 1.0, 1.0, curve(t, 1u))${gradient ? ' * gradientColor(t)' : ''};
	${
		mesh
			? `
	center += (local * vec4f(vec3f(rotation * point.xy, point.z) * size, 0.0)).xyz;
	out.uv = uv;
	out.color *= color;`
			: `
	let corner = vec2f(f32(id & 1u), f32(id >> 1u));
	let pivot = u[${Slot.Pivot}];
	${oriented ? velocityBillboard : `let xy = rotation * ((corner - pivot.xy) * vec2f(1.0, -pivot.z) * size);`}
	center += u[${Slot.Right}].xyz * xy.x + u[${Slot.Up}].xyz * xy.y;
	let region = u[${Slot.Region}];
	let frame = floor(age * clock.w) % clock.z;
	out.uv = region.xy + corner * region.zw + vec2f(frame * pivot.w, 0.0);`
	}
	`
	}
	${world ? 'out.world = center;' : ''}
	out.position = mat4x4f(u[0],u[1],u[2],u[3]) * vec4f(center, 1.0);
	out.position.z = (out.position.z + out.position.w) * 0.5;
	return out;
}

@fragment fn fragment(in: Vertex) -> @location(0) vec4f {
	var result = in.color${textured ? ' * textureSample(image, linearSampler, in.uv)' : ''};
	${
		soft
			? `
	let depth = textureLoad(sceneDepth, vec2i(in.position.xy), 0);
	let fade = u[${Slot.Simulation}];
	let scale = select(1.0, fade.w - depth, fade.w > 0.0);
	let gap = (depth - in.position.z) * fade.x / max(scale * in.position.w, 1e-12);

	if (depth < 1.0) {
		result.a *= clamp(gap, 0.0, 1.0);
	}`
			: ''
	}
	${shadow ? 'result = vec4f(result.rgb * visibility(in.world, vec3f(0.0), 1.0), result.a);' : ''}
	${fog ? 'result = vec4f(applyFog(result.rgb, in.world), result.a);' : ''}
	return result;
}`;
};
