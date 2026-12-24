/** Direct lighting only. Ambient, emission and fog are evaluated once after accumulation. */
export const lightingShader = /* wgsl */ `
	struct SurfaceLighting {
		normal: vec3f,
		eyeDir: vec3f,
		f0: vec3f,
		diffuse: vec3f,
		nv: f32,
		a2: f32,
		k: f32,
		viewGeometry: f32
	}

	fn surfaceLighting(n: vec3f, world: vec3f, color: vec3f, factors: vec2f) -> SurfaceLighting {
		let metallic = clamp(factors.x, 0.0, 1.0);
		let roughness = clamp(factors.y, 0.045, 1.0);
		let v = normalize(view.eye.xyz - world);
		let nv = max(dot(n, v), 0.001);
		let a2 = roughness * roughness * roughness * roughness;
		let k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
		return SurfaceLighting(n, v, mix(vec3f(0.04), color, metallic),
			(1.0 - metallic) * color / 3.141593, nv, a2, k, nv / (nv * (1.0 - k) + k));
	}

	fn directLight(s: SurfaceLighting, direction: vec3f, energy: vec3f) -> vec3f {
		let nl = dot(s.normal, direction);
		if (nl <= 0.0) {
			return vec3f(0.0);
		}
		let halfDir = s.eyeDir + direction;
		let h = halfDir * inverseSqrt(max(dot(halfDir, halfDir), 1e-10));
		let nh = max(dot(s.normal, h), 0.0);
		let vh = clamp(dot(s.eyeDir, h), 0.0, 1.0);
		let d = nh * nh * (s.a2 - 1.0) + 1.0;
		let distribution = s.a2 / (3.141593 * d * d);
		let g = (nl / (nl * (1.0 - s.k) + s.k)) * s.viewGeometry;
		let f = s.f0 + (1.0 - s.f0) * pow(1.0 - vh, 5.0);
		let diffuse = (1.0 - f) * s.diffuse;
		return (diffuse + distribution * g * f / max(4.0 * s.nv * nl, 0.001)) * energy * nl;
	}

	fn additionalLights(s: SurfaceLighting, world: vec3f) -> vec3f {
		var sum = vec3f(0.0);
		for (var i = 1; i < i32(view.light.w); i++) {
			let source = view.extraDirections[i - 1];
			sum += directLight(s, source.axis.xyz, source.energy.rgb);
		}
		for (var i = 0; i < i32(view.radiance.w); i++) {
			let lamp = view.localLights[i];
			let delta = lamp.position.xyz - world;
			let distance2 = dot(delta, delta);
			let rangeRatio = distance2 * lamp.position.w;
			if (rangeRatio >= 1.0 || distance2 <= 0.0) {
				continue;
			}

			let direction = delta * inverseSqrt(distance2);
			// Inverse square with a smooth cutoff at range and a finite near limit.
			let fade = 1.0 - rangeRatio * rangeRatio;
			var attenuation = fade * fade / max(distance2, 0.0001);
			let outer = lamp.energy.w;
			if (outer >= -1.0) {
				let cosine = dot(direction, lamp.axis.xyz);
				if (cosine < outer) {
					continue;
				}
				let inner = lamp.axis.w;
				if (inner > outer) {
					attenuation *= smoothstep(outer, inner, cosine);
				}
			}
			sum += directLight(s, direction, lamp.energy.rgb * attenuation);
		}
		return sum;
	}
`;
