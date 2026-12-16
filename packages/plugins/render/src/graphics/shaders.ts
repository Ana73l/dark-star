const glUniforms = `
	layout(std140) uniform View {
		mat4 viewProjection;
		vec4 eye;
		vec4 light;
		vec4 radiance;
	};

	layout(std140) uniform Draw {
		mat4 node;
		mat4 nodeNormal;
		vec4 baseColor;
		vec4 surface;
		vec4 emission;
		vec4 uvSets;
		vec4 options;
		vec4 flags;
	};
`;

export const glVertex = `#version 300 es
	precision highp float;
	${glUniforms}
	layout(location=0) in vec3 position;
	layout(location=1) in vec3 normal;
	layout(location=2) in vec2 uv0;
	layout(location=3) in vec2 uv1;
	layout(location=4) in vec4 color;
	layout(location=5) in vec3 translation;
	layout(location=6) in vec4 rotation;
	layout(location=7) in vec3 scale;
	layout(location=8) in vec4 tint;
	out vec3 vWorld;
	out vec3 vNormal;
	out vec4 vUv;
	out vec4 vColor;
	flat out float vWinding;

	vec3 rotate(vec4 q, vec3 p) {
		vec3 t = 2.0 * cross(q.xyz, p);
		return p + q.w * t + cross(q.xyz, t);
	}

	void main() {
		vec3 local = (node * vec4(position, 1.0)).xyz;
		vWorld = translation + rotate(rotation, local * scale);
		vNormal = rotate(rotation, (nodeNormal * vec4(normal, 0.0)).xyz / scale);
		vUv = vec4(uv0, uv1);
		vColor = color * tint;
		vWinding = emission.w * scale.x * scale.y * scale.z;
		gl_Position = viewProjection * vec4(vWorld, 1.0);
	}
`;

export const glFragment = `#version 300 es
	precision highp float;
	${glUniforms}
	uniform sampler2D baseMap;
	uniform sampler2D metalMap;
	uniform sampler2D normalMap;
	uniform sampler2D occlusionMap;
	uniform sampler2D emissiveMap;
	in vec3 vWorld;
	in vec3 vNormal;
	in vec4 vUv;
	in vec4 vColor;
	flat in float vWinding;
	out vec4 outColor;

	vec2 uv(float set) {
		return set < 0.5 ? vUv.xy : vUv.zw;
	}

	void main() {
		int mask = int(flags.y);
		vec4 color = baseColor * vColor;

		if ((mask & 1) != 0) {
			color *= texture(baseMap, uv(uvSets.x));
		}

		bool front = gl_FrontFacing == (vWinding >= 0.0);
		vec3 n = normalize(vNormal) * (front ? 1.0 : -1.0);

		if ((mask & 4) != 0) {
			vec2 coords = uv(uvSets.z);
			vec3 dx = dFdx(vWorld);
			vec3 dy = dFdy(vWorld);
			vec2 tx = dFdx(coords);
			vec2 ty = dFdy(coords);
			vec3 m = texture(normalMap, coords).xyz * 2.0 - 1.0;
			float det = tx.x * ty.y - tx.y * ty.x;

			if (abs(det) > 0.000001) {
				vec3 t = normalize(dx * ty.y - dy * tx.y) * sign(det);
				vec3 b = normalize(dy * tx.x - dx * ty.x) * sign(det);
				n = normalize(mat3(t, b, n) * vec3(m.xy * surface.z, m.z));
			}
		}

		if ((!front && options.w < 0.5) || (options.y == 1.0 && color.a < options.z)) {
			discard;
		}

		float alpha = options.y == 2.0 ? color.a : 1.0;

		if (flags.x > 0.5) {
			outColor = vec4(color.rgb, alpha);
			return;
		}

		vec2 factors = surface.xy;

		if ((mask & 2) != 0) {
			factors *= texture(metalMap, uv(uvSets.y)).bg;
		}

		float metallic = clamp(factors.x, 0.0, 1.0);
		float roughness = clamp(factors.y, 0.045, 1.0);
		vec3 v = normalize(eye.xyz - vWorld);
		vec3 h = normalize(v + light.xyz);
		float nl = max(dot(n, light.xyz), 0.0);
		float nv = max(dot(n, v), 0.001);
		float nh = max(dot(n, h), 0.0);
		float vh = max(dot(v, h), 0.0);
		float a2 = roughness * roughness * roughness * roughness;
		float d = nh * nh * (a2 - 1.0) + 1.0;
		float D = a2 / (3.141593 * d * d);
		float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
		float g = (nl / max(nl * (1.0 - k) + k, 0.001)) * (nv / (nv * (1.0 - k) + k));
		vec3 f0 = mix(vec3(0.04), color.rgb, metallic);
		vec3 f = f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
		vec3 diffuse = (1.0 - f) * (1.0 - metallic) * color.rgb / 3.141593;
		vec3 direct = (diffuse + D * g * f / max(4.0 * nv * nl, 0.001)) * radiance.rgb * nl;

		float occlusion = 1.0;

		if ((mask & 8) != 0) {
			occlusion = mix(1.0, texture(occlusionMap, uv(uvSets.w)).r, surface.w);
		}

		vec3 emitted = emission.rgb;

		if ((mask & 16) != 0) {
			emitted *= texture(emissiveMap, uv(options.x)).rgb;
		}

		outColor = vec4(direct + color.rgb * 0.08 * occlusion + emitted, alpha);
	}
`;

export const glScreenVertex = `#version 300 es
	out vec2 uv;

	void main() {
		vec2 xy = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
		uv = xy;
		gl_Position = vec4(xy * 2.0 - 1.0, 0.0, 1.0);
	}
`;

export const glScreenFragment = `#version 300 es
	precision highp float;
	uniform sampler2D sceneColor;
	in vec2 uv;
	out vec4 outColor;

	void main() {
		vec3 c = texture(sceneColor, uv).rgb;
		outColor = vec4(mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
			step(vec3(0.0031308), c)), 1.0);
	}
`;

export const wgsl = `
	struct View {
		viewProjection: mat4x4f,
		eye: vec4f,
		light: vec4f,
		radiance: vec4f
	}

	struct Draw {
		node: mat4x4f,
		nodeNormal: mat4x4f,
		baseColor: vec4f,
		surface: vec4f,
		emission: vec4f,
		uvSets: vec4f,
		options: vec4f,
		flags: vec4f
	}

	struct Vertex {
		@builtin(position) clip: vec4f,
		@location(0) world: vec3f,
		@location(1) normal: vec3f,
		@location(2) uv: vec4f,
		@location(3) color: vec4f,
		@location(4) @interpolate(flat) winding: f32
	}

	@group(0) @binding(0) var<uniform> view: View;
	@group(1) @binding(0) var<uniform> draw: Draw;
	@group(1) @binding(1) var baseMap: texture_2d<f32>;
	@group(1) @binding(2) var baseSampler: sampler;
	@group(1) @binding(3) var metalMap: texture_2d<f32>;
	@group(1) @binding(4) var metalSampler: sampler;
	@group(1) @binding(5) var normalMap: texture_2d<f32>;
	@group(1) @binding(6) var normalSampler: sampler;
	@group(1) @binding(7) var occlusionMap: texture_2d<f32>;
	@group(1) @binding(8) var occlusionSampler: sampler;
	@group(1) @binding(9) var emissiveMap: texture_2d<f32>;
	@group(1) @binding(10) var emissiveSampler: sampler;

	fn rotate(q: vec4f, p: vec3f) -> vec3f {
		let t = 2.0 * cross(q.xyz, p);
		return p + q.w * t + cross(q.xyz, t);
	}

	@vertex fn vertex(
		@location(0) position: vec3f, @location(1) normal: vec3f,
		@location(2) uv0: vec2f, @location(3) uv1: vec2f, @location(4) color: vec4f,
		@location(5) translation: vec3f, @location(6) rotation: vec4f,
		@location(7) scale: vec3f, @location(8) tint: vec4f
	) -> Vertex {
		let local = (draw.node * vec4f(position, 1)).xyz;
		let world = translation + rotate(rotation, local * scale);
		let n = rotate(rotation, (draw.nodeNormal * vec4f(normal, 0)).xyz / scale);
		let clip = view.viewProjection * vec4f(world, 1);
		return Vertex(vec4f(clip.xy, (clip.z + clip.w) * 0.5, clip.w), world, n,
			vec4f(uv0, uv1), color * tint, draw.emission.w * scale.x * scale.y * scale.z);
	}

	fn coords(uv: vec4f, index: f32) -> vec2f {
		return select(uv.zw, uv.xy, index < 0.5);
	}

	@fragment fn fragment(input: Vertex, @builtin(front_facing) face: bool) -> @location(0) vec4f {
		let mask = u32(draw.flags.y);
		var color = draw.baseColor * input.color;

		if ((mask & 1u) != 0u) {
			color *= textureSample(baseMap, baseSampler, coords(input.uv, draw.uvSets.x));
		}

		let front = face == (input.winding >= 0.0);
		var n = normalize(input.normal) * select(-1.0, 1.0, front);

		if ((mask & 4u) != 0u) {
			let uv = coords(input.uv, draw.uvSets.z);
			let dx = dpdx(input.world);
			let dy = dpdy(input.world);
			let tx = dpdx(uv);
			let ty = dpdy(uv);
			let unpacked = textureSample(normalMap, normalSampler, uv).xyz * 2.0 - 1.0;
			let det = tx.x * ty.y - tx.y * ty.x;

			if (abs(det) > 0.000001) {
				let t = normalize(dx * ty.y - dy * tx.y) * sign(det);
				let b = normalize(dy * tx.x - dx * ty.x) * sign(det);
				n = normalize(mat3x3f(t, b, n) * vec3f(unpacked.xy * draw.surface.z, unpacked.z));
			}
		}

		var factors = draw.surface.xy;

		if ((mask & 2u) != 0u) {
			factors *= textureSample(metalMap, metalSampler, coords(input.uv, draw.uvSets.y)).bg;
		}

		var occlusion = 1.0;

		if ((mask & 8u) != 0u) {
			occlusion = mix(1.0, textureSample(occlusionMap, occlusionSampler, coords(input.uv, draw.uvSets.w)).r, draw.surface.w);
		}

		var emitted = draw.emission.rgb;

		if ((mask & 16u) != 0u) {
			emitted *= textureSample(emissiveMap, emissiveSampler, coords(input.uv, draw.options.x)).rgb;
		}

		if ((!front && draw.options.w < 0.5) || (draw.options.y == 1.0 && color.a < draw.options.z)) {
			discard;
		}

		let alpha = select(1.0, color.a, draw.options.y == 2.0);

		if (draw.flags.x > 0.5) {
			return vec4f(color.rgb, alpha);
		}

		let metallic = clamp(factors.x, 0.0, 1.0);
		let roughness = clamp(factors.y, 0.045, 1.0);
		let v = normalize(view.eye.xyz - input.world);
		let h = normalize(v + view.light.xyz);
		let nl = max(dot(n, view.light.xyz), 0.0);
		let nv = max(dot(n, v), 0.001);
		let nh = max(dot(n, h), 0.0);
		let vh = max(dot(v, h), 0.0);
		let a2 = roughness * roughness * roughness * roughness;
		let d = nh * nh * (a2 - 1.0) + 1.0;
		let distribution = a2 / (3.141593 * d * d);
		let k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
		let g = (nl / max(nl * (1.0 - k) + k, 0.001)) * (nv / (nv * (1.0 - k) + k));
		let f0 = mix(vec3f(0.04), color.rgb, metallic);
		let f = f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
		let diffuse = (1.0 - f) * (1.0 - metallic) * color.rgb / 3.141593;
		let direct = (diffuse + distribution * g * f / max(4.0 * nv * nl, 0.001)) * view.radiance.rgb * nl;

		return vec4f(direct + color.rgb * 0.08 * occlusion + emitted, alpha);
	}
`;
