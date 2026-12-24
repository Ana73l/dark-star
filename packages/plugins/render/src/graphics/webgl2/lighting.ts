/** Direct lighting only. Ambient, emission and fog are evaluated once after accumulation. */
export const lightingShader = /* glsl */ `
	struct SurfaceLighting {
		vec3 normal;
		vec3 eyeDir;
		vec3 f0;
		vec3 diffuse;
		float nv;
		float a2;
		float k;
		float viewGeometry;
	};

	SurfaceLighting surfaceLighting(vec3 n, vec3 world, vec3 color, float metallic, float roughness) {
		vec3 v = normalize(eye.xyz - world);
		float nv = max(dot(n, v), 0.001);
		float a2 = roughness * roughness * roughness * roughness;
		float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
		return SurfaceLighting(n, v, mix(vec3(0.04), color, metallic),
			(1.0 - metallic) * color / 3.141593, nv, a2, k, nv / (nv * (1.0 - k) + k));
	}

	vec3 directLight(SurfaceLighting s, vec3 direction, vec3 energy) {
		float nl = dot(s.normal, direction);
		if (nl <= 0.0) {
			return vec3(0.0);
		}
		vec3 halfDir = s.eyeDir + direction;
		vec3 h = halfDir * inversesqrt(max(dot(halfDir, halfDir), 1e-10));
		float nh = max(dot(s.normal, h), 0.0);
		float vh = clamp(dot(s.eyeDir, h), 0.0, 1.0);
		float d = nh * nh * (s.a2 - 1.0) + 1.0;
		float distribution = s.a2 / (3.141593 * d * d);
		float g = (nl / (nl * (1.0 - s.k) + s.k)) * s.viewGeometry;
		vec3 f = s.f0 + (1.0 - s.f0) * pow(1.0 - vh, 5.0);
		vec3 diffuse = (1.0 - f) * s.diffuse;
		return (diffuse + distribution * g * f / max(4.0 * s.nv * nl, 0.001)) * energy * nl;
	}

	vec3 additionalLights(SurfaceLighting s, vec3 world) {
		vec3 sum = vec3(0.0);
		for (int i = 1; i < int(light.w); i++) {
			DirectionalLight source = extraDirections[i - 1];
			sum += directLight(s, source.axis.xyz, source.energy.rgb);
		}
		for (int i = 0; i < int(radiance.w); i++) {
			LocalLight lamp = localLights[i];
			vec3 delta = lamp.position.xyz - world;
			float distance2 = dot(delta, delta);
			float relative = distance2 * lamp.position.w;
			if (relative >= 1.0 || distance2 <= 0.0) {
				continue;
			}

			vec3 direction = delta * inversesqrt(distance2);
			// Inverse square with a smooth cutoff at range and a finite near limit.
			float fade = 1.0 - relative * relative;
			float attenuation = fade * fade / max(distance2, 0.0001);
			float outer = lamp.energy.w;
			if (outer >= -1.0) {
				float cosine = dot(direction, lamp.axis.xyz);
				if (cosine < outer) {
					continue;
				}
				float inner = lamp.axis.w;
				if (inner > outer) {
					attenuation *= smoothstep(outer, inner, cosine);
				}
			}
			sum += directLight(s, direction, lamp.energy.rgb * attenuation);
		}
		return sum;
	}
`;
