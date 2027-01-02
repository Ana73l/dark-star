import { ParticleFeature as Feature } from '../../particles/features';
import { DIRECTION_CENTER, DIRECTION_RADIX } from '../../particles/ribbons';
import { GRADIENT_SLOTS, Slot, UNIFORM_SLOTS } from '../../particles/uniforms';

import { environmentShader } from './environment';
import { glShadows, glViewUniforms } from './shaders';

/**
 * @internal
 *
 * Integrates one particle per vertex invocation and writes the result through transform
 * feedback.
 *
 * @remarks
 * Use unsigned words for the appearance attributes so the packed tint survives an exact copy,
 * including bit patterns that would otherwise be interpreted as NaNs.
 */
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
	float dt = min(clock.y, clock.x - birth.w);

	if (dt <= 0.0 || clock.x - birth.w >= velocity.w) {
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
	nextVelocity.xyz = (velocity.xyz + a * dt) / (1.0 + gravity.w * dt);
	nextPosition.xyz = birth.xyz + nextVelocity.xyz * dt;
}`;

export const discardFragment = `#version 300 es
precision highp float;
void main() {}`;

/** Matches the WebGPU layer layout, including exact normalized-age breakpoints. */
const sampleGradient = `
vec4 gradientColor(float t) {
	int count = int(u[${Slot.Lengths}].w);
	vec4 previous = u[${Slot.Gradient + 1}];
	float start = 0.0;

	for (int i = 1; i < count; i++) {
		int k = ${Slot.Gradient} + 2 * i;
		float end = u[k].x;
		vec4 color = u[k + 1];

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
	vec3 v = velocity.xyz;

	if (u[${Slot.Lengths}].z == 0.0) {
		v += age * u[${Slot.Acceleration}].xyz;
	}
	v = (local * vec4(v, 0.0)).xyz;
	vec2 projected = vec2(dot(v, u[${Slot.Right}].xyz), dot(v, u[${Slot.Up}].xyz));
	float speed = length(projected);
	vec4 params = u[${Slot.Simulation}];
	vec2 xy = rotation * ((corner - pivot.xy) * vec2(size, -(pivot.z * size + params.z * speed)));

	if (params.y != 0.0 && speed > 0.000001) {
		vec2 axis = projected / speed;
		xy = mat2(axis.y, -axis.x, axis.x, axis.y) * xy;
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
	float side = float(gl_VertexID & 1);
	bool head = gl_VertexID >= 2;
	vec2 clock = u[${Slot.Time}].xy;
	vec2 ages = (clock.x - vec2(birth.w, velocity.w)) * clock.y;

	if (ages.y >= 1.0) {
		gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
		return;
	}

	vec4 point = head ? velocity : birth;
	point.w = head ? ages.y : ages.x;

	if (point.w > 1.0) {
		float fraction = (point.w - 1.0) / max(point.w - ages.y, 1e-8);
		point.xyz = mix(point.xyz, velocity.xyz, clamp(fraction, 0.0, 1.0));
	}

	float t = clamp(point.w, 0.0, 1.0);
	uint code = uint(head ? spin.y : spin.x);
	const uint radix = ${DIRECTION_RADIX}u;
	vec3 tangent = vec3(code % radix, (code / radix) % radix, code / (radix * radix)) - ${DIRECTION_CENTER}.0;
	vec3 right = u[${Slot.Right}].xyz;
	vec3 up = u[${Slot.Up}].xyz;
	vec2 axis = vec2(-dot(tangent, up), dot(tangent, right));
	float radius = (0.5 - side) * curve(t, 0) * spin.z;
	axis *= radius * inversesqrt(max(dot(axis, axis), 1e-8));
	vec3 center = point.xyz + axis.x * right + axis.y * up;
	vec4 region = u[${Slot.Region}];
	uv = region.xy + vec2(t, side) * region.zw;
	multiplier = tint * u[${Slot.Color}] * vec4(1.0, 1.0, 1.0, curve(t, 1))${gradient ? ' * gradientColor(t)' : ''};`;

/**
 * @internal
 *
 * Builds the vertex stage for the layer's geometry, motion and lifetime curves.
 *
 * @remarks
 * Analytic motion uses the launch record directly. Integrated motion reads the updated
 * position so drawing another camera never advances the simulation.
 */
export const particleVertex = (key: number): string => {
	const mesh = !!(key & Feature.Mesh);
	const gradient = !!(key & Feature.Gradient);
	const oriented = !!(key & Feature.Oriented);
	const world = !!(key & (Feature.Fog | Feature.Shadow));

	return `#version 300 es
uniform vec4 u[${gradient ? GRADIENT_SLOTS : UNIFORM_SLOTS}];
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
${world ? 'out vec3 vWorld;' : ''}

${gradient ? sampleGradient : ''}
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
	${
		key & Feature.Ribbon
			? ribbonVertex(gradient)
			: `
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
	multiplier = tint * u[${Slot.Color}] * vec4(1.0, 1.0, 1.0, curve(t, 1))${gradient ? ' * gradientColor(t)' : ''};
	${
		mesh
			? `
	center += (local * vec4(vec3(rotation * point.xy, point.z) * size, 0.0)).xyz;
	uv = texcoord;
	multiplier *= color;`
			: `
	vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
	vec4 pivot = u[${Slot.Pivot}];
	${oriented ? velocityBillboard : `vec2 xy = rotation * ((corner - pivot.xy) * vec2(1.0, -pivot.z) * size);`}
	center += u[${Slot.Right}].xyz * xy.x + u[${Slot.Up}].xyz * xy.y;
	vec4 region = u[${Slot.Region}];
	float frame = mod(floor(age * clock.w), clock.z);
	uv = region.xy + corner * region.zw + vec2(frame * pivot.w, 0.0);`
	}
	`
	}
	${world ? 'vWorld = center;' : ''}
	gl_Position = mat4(u[0],u[1],u[2],u[3]) * vec4(center, 1.0);
}`;
};

/**
 * @internal
 *
 * Selects the texture, depth fade, shadow and fog operations needed by the current surface.
 */
export const particleFragment = (key: number): string => {
	const textured = !!(key & Feature.Texture);
	const soft = !!(key & Feature.Soft);
	const fog = !!(key & Feature.Fog);
	const shadow = !!(key & Feature.Shadow);
	const additive = !!(key & Feature.Additive);
	const gradient = !!(key & Feature.Gradient);

	return `#version 300 es
precision highp float;
${fog || shadow ? glViewUniforms + 'in vec3 vWorld;' : ''}
${fog ? environmentShader(undefined, additive) : ''}
${shadow ? glShadows() : ''}
${
	soft
		? `uniform highp sampler2D sceneDepth;
uniform vec4 u[${gradient ? GRADIENT_SLOTS : UNIFORM_SLOTS}];`
		: ''
}
${textured ? 'uniform highp sampler2D image;' : ''}
in vec2 uv;
in vec4 multiplier;
out vec4 result;

void main() {
	result = multiplier${textured ? ' * texture(image, uv)' : ''};
	${
		soft
			? `
	float depth = texelFetch(sceneDepth, ivec2(gl_FragCoord.xy), 0).r;
	vec4 fade = u[${Slot.Simulation}];
	float scale = fade.w > 0.0 ? fade.w - depth : 1.0;
	float gap = (depth - gl_FragCoord.z) * fade.x / max(scale * gl_FragCoord.w, 1e-12);

	if (depth < 1.0) {
		result.a *= clamp(gap, 0.0, 1.0);
	}`
			: ''
	}
	${shadow ? 'result.rgb *= visibility(vWorld, vec3(0.0), 1.0);' : ''}
	${fog ? 'result.rgb = applyFog(result.rgb, vWorld);' : ''}
}`;
};
