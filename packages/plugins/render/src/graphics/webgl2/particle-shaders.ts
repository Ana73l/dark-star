import { Slot, UNIFORM_SLOTS } from '../../particles/uniforms';

/** Transform feedback copies the packed tint bit-for-bit, including values that encode NaNs as floats. */
export const particleMotion = `#version 300 es
uniform vec4 u[${Slot.Simulation + 1}];
layout(location = 0) in vec4 birth;
layout(location = 1) in vec4 velocity;
layout(location = 2) in uvec4 appearance;
out vec4 nextPosition;
out vec4 nextVelocity;
flat out uvec4 nextAppearance;

void main() {
	vec4 clock = u[${Slot.Time}];
	vec4 gravity = u[${Slot.Acceleration}];
	vec4 noise = u[${Slot.Noise}];
	vec4 field = u[${Slot.Field}];
	vec4 bounds = u[${Slot.Simulation}];
	nextAppearance = appearance;
	nextPosition = birth;
	nextVelocity = velocity;
	if (clock.x - birth.w >= velocity.w) {
		return;
	}
	vec3 a = gravity.xyz;
	if (field.w != 0.0) {
		vec3 d = field.xyz - birth.xyz;
		a += d * (field.w / (dot(d,d) + bounds.x));
	}
	if (noise.x != 0.0) {
		a += noise.x * sin(birth.yzx * noise.y + noise.w);
	}
	if (bounds.w != 0.0) {
		a.z = 0.0;
	}
	nextVelocity.xyz = (velocity.xyz + a * clock.y) / (1.0 + gravity.w * clock.y);
	nextPosition.xyz = birth.xyz + nextVelocity.xyz * clock.y;
}`;

export const discardFragment = `#version 300 es
precision highp float;
void main() {}`;

/** Matches the WebGPU layer layout, including exact normalized-age breakpoints. */
export const particleVertex = (mesh: boolean): string => `#version 300 es
uniform vec4 u[${UNIFORM_SLOTS}];
layout(location = 0) in vec4 birth;
layout(location = 1) in vec4 velocity;
layout(location = 2) in vec3 spin;
layout(location = 3) in vec4 tint;
${
	mesh
		? `
layout(location = 4) in vec3 point;
layout(location = 5) in vec2 texcoord;
layout(location = 6) in vec4 color;`
		: ''
}
out vec2 uv;
out vec4 multiplier;

float curve(float t, int channel) {
	int count = int(u[${Slot.Lengths}][channel]);
	int offset = channel * 2;
	if (count == 2) {
		return mix(u[${Slot.Keys}][offset + 1], u[${Slot.Keys + 1}][offset + 1], t);
	}
	vec4 previous = u[${Slot.Keys}];
	for (int i = 1; i < count; i++) {
		vec4 key = u[${Slot.Keys} + i];
		if (t <= key[offset]) {
			float f = (t - previous[offset]) / (key[offset] - previous[offset]);
			return mix(previous[offset + 1], key[offset + 1], f);
		}
		previous = key;
	}
	return previous[offset + 1];
}

void main() {
	vec4 clock = u[${Slot.Time}];
	float age = max(0.0, clock.x - birth.w);
	if (age >= velocity.w) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}
	float t = age / velocity.w;
	float size = curve(t, 0) * spin.z * u[${Slot.Right}].w;
	float angle = spin.x + spin.y * age + u[${Slot.Up}].w;
	float c = cos(angle);
	float s = sin(angle);
	mat2 rotation = mat2(c, s, -s, c);
	vec3 p = birth.xyz;
	if (u[${Slot.Lengths}].z == 0.0) {
		p += age * (velocity.xyz + 0.5 * age * u[${Slot.Acceleration}].xyz);
	}
	mat4 local = mat4(u[4],u[5],u[6],u[7]);
	vec3 center = (local * vec4(p, 1.0)).xyz;
	multiplier = tint * u[${Slot.Color}] * vec4(1.0, 1.0, 1.0, curve(t, 1));
	${
		mesh
			? `
	center += (local * vec4(vec3(rotation * point.xy, point.z) * size, 0.0)).xyz;
	uv = texcoord;
	multiplier *= color;`
			: `
	vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
	vec4 pivot = u[${Slot.Pivot}];
	vec2 xy = rotation * ((corner - pivot.xy) * vec2(1.0, -pivot.z) * size);
	center += u[${Slot.Right}].xyz * xy.x + u[${Slot.Up}].xyz * xy.y;
	vec4 region = u[${Slot.Region}];
	float frame = mod(floor(age * clock.w), clock.z);
	uv = region.xy + corner * region.zw + vec2(frame * pivot.w, 0.0);`
	}
	gl_Position = mat4(u[0],u[1],u[2],u[3]) * vec4(center, 1.0);
}`;

export const particleFragment = (textured: boolean): string => `#version 300 es
precision highp float;
${textured ? 'uniform highp sampler2D image;' : ''}
in vec2 uv;
in vec4 multiplier;
out vec4 result;

void main() {
	result = multiplier${textured ? ' * texture(image, uv)' : ''};
}`;
