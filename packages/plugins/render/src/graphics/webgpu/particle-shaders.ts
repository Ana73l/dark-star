import { Slot, UNIFORM_SLOTS } from '../../particles/uniforms';

export const WORKGROUP_SIZE = 128;

const uniforms = `@group(0) @binding(0) var<uniform> u: array<vec4f, ${UNIFORM_SLOTS}>;`;

/** One invocation owns one previous-frame record. Newly born slots skip the first integration. */
export const simulateParticles = `
${uniforms}
struct Record {
	position: vec4f,
	velocity: vec4f,
	appearance: vec4u
}
@group(0) @binding(1) var<storage, read_write> particles: array<Record>;

@compute @workgroup_size(${WORKGROUP_SIZE})
fn simulate(@builtin(global_invocation_id) id: vec3u) {
	let bounds = u[${Slot.Simulation}];
	let i = id.x + u32(bounds.y);
	if (i >= u32(bounds.z)) { return; }
	let p = particles[i].position;
	let v = particles[i].velocity;
	let time = u[${Slot.Time}];
	if (time.x - p.w >= v.w) { return; }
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
	if (bounds.w != 0.0) { a.z = 0.0; }
	let next = (v.xyz + a * time.y) / (1.0 + gravity.w * time.y);
	particles[i].velocity = vec4f(next, v.w);
	particles[i].position = vec4f(p.xyz + next * time.y, p.w);
}`;

/** Specialize geometry and texture bindings once per pipeline, outside the draw loop. */
export const particleShader = (mesh: boolean, textured: boolean): string => `
${uniforms}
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
	@location(1) color: vec4f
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

@vertex fn vertex(
	@location(0) birth: vec4f,
	@location(1) velocity: vec4f,
	@location(2) spin: vec3f,
	@location(3) tint: vec4f,
	${
		mesh
			? '@location(4) point: vec3f, @location(5) uv: vec2f, @location(6) color: vec4f'
			: '@builtin(vertex_index) id: u32'
	}
) -> Vertex {
	var out: Vertex;
	let clock = u[${Slot.Time}];
	let age = max(0.0, clock.x - birth.w);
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
	out.color = tint * u[${Slot.Color}] * vec4f(1.0, 1.0, 1.0, curve(t, 1u));
	${
		mesh
			? `
	center += (local * vec4f(vec3f(rotation * point.xy, point.z) * size, 0.0)).xyz;
	out.uv = uv;
	out.color *= color;`
			: `
	let corner = vec2f(f32(id & 1u), f32(id >> 1u));
	let pivot = u[${Slot.Pivot}];
	let xy = rotation * ((corner - pivot.xy) * vec2f(1.0, -pivot.z) * size);
	center += u[${Slot.Right}].xyz * xy.x + u[${Slot.Up}].xyz * xy.y;
	let region = u[${Slot.Region}];
	let frame = floor(age * clock.w) % clock.z;
	out.uv = region.xy + corner * region.zw + vec2f(frame * pivot.w, 0.0);`
	}
	out.position = mat4x4f(u[0],u[1],u[2],u[3]) * vec4f(center, 1.0);
	out.position.z = (out.position.z + out.position.w) * 0.5;
	return out;
}

@fragment fn fragment(in: Vertex) -> @location(0) vec4f {
	return in.color${textured ? ' * textureSample(image, linearSampler, in.uv)' : ''};
}`;
