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
