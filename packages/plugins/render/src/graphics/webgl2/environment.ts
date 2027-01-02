import { FogMode } from '@dark-star/graphics';

import { loopCount, type ViewFeatures } from '../view-features';

/** Linear ambient illumination and view-space attenuation shared by all GLSL materials. */
export const environmentShader = (features?: ViewFeatures, additive = false) => /* glsl */ `
	float elevation(vec3 value) {
		return ${features ? (features.zUp ? 'value.z' : 'value.y') : 'cameraRay.w == 0.0 ? value.y : value.z'};
	}

	vec3 ambientLight(vec3 normal) {
		if (${features ? !features.hemisphere : 'ambientSky.w == 0.0'}) {
			return ambientSky.rgb;
		}
		float up = clamp(elevation(normal), -1.0, 1.0);
		vec3 pole = up < 0.0 ? ambientGround.rgb : ambientSky.rgb;
		return mix(ambientHorizon.rgb, pole, abs(up));
	}

	// Integrate exponential density along the ray after the clear interval.
	// Starting from the lower endpoint keeps the exponential ratio bounded.
	float fogOpacity(FogLayer layer, float distanceToEye, float height, float slope) {
		float span = max(0.0, distanceToEye - layer.curve.y);
		float depth = span * layer.curve.z;
		if (layer.curve.x == ${FogMode.Linear}.0) {
			return min(1.0, depth);
		}
		if (layer.curve.w > 0.0) {
			float rise = slope * span;
			float low = height - max(rise, 0.0);
			float gradient = abs(rise) * layer.curve.w;
			float mean = gradient < 0.001 ? 1.0 : (1.0 - exp(-gradient)) / gradient;
			depth *= exp(clamp((layer.height.x - low) * layer.curve.w, -60.0, 60.0)) * mean;
		}
		if (layer.curve.x == ${FogMode.ExponentialSquared}.0) {
			depth *= depth;
		}
		return 1.0 - exp(-depth);
	}

	vec3 toLocal(vec4 q, vec3 point) {
		vec3 t = 2.0 * cross(q.xyz, point);
		return point + q.w * t + cross(q.xyz, t);
	}

	// Clip the chord or slab interval to the segment ending at this surface.
	float mistLength(FogVolume volume, vec3 origin, vec3 direction, float limit) {
		vec3 offset = origin - volume.center.xyz;
		float radius = volume.center.w;
		if (${features?.axisAligned ? 'false' : 'radius > 0.0'}) {
			float t = -dot(offset, direction);
			vec3 nearest = offset + t * direction;
			float chord = sqrt(max(0.0, radius * radius - dot(nearest, nearest)));
			return max(0.0, min(limit, t + chord) - max(0.0, t - chord));
		}

		vec3 p = ${features?.axisAligned ? 'offset' : 'toLocal(volume.rotation, offset)'};
		vec3 d = ${features?.axisAligned ? 'direction' : 'toLocal(volume.rotation, direction)'};
		bvec3 parallel = lessThan(abs(d), vec3(1e-8));
		vec3 extent = volume.extent.xyz;
		vec3 reciprocal = 1.0 / mix(d, vec3(1.0), parallel);
		vec3 a = (-extent - p) * reciprocal;
		vec3 b = (extent - p) * reciprocal;
		vec3 lo = mix(min(a, b), vec3(0.0), parallel);
		vec3 hi = mix(max(a, b), mix(vec3(0.0), vec3(limit), lessThanEqual(abs(p), extent)), parallel);
		float entry = max(0.0, max(lo.x, max(lo.y, lo.z)));
		float exitPoint = min(limit, min(hi.x, min(hi.y, hi.z)));
		return max(0.0, exitPoint - entry);
	}

	vec3 applyFog(vec3 color, vec3 world) {
		int layers = ${loopCount(features?.layers, 'int(ambientGround.w)')};
		int volumes = ${loopCount(features?.volumes, 'int(ambientHorizon.w)')};
		if (layers == 0 && volumes == 0) {
			return color;
		}

		vec3 ray = world - eye.xyz;
		if (${features?.orthographic ?? 'eye.w != 0.0'}) {
			ray = cameraRay.xyz * dot(cameraRay.xyz, ray);
		}
		float distanceToEye = length(ray);
		vec3 direction = ray / max(distanceToEye, 1e-8);
		vec3 result = color;
		for (int i = 0; i < layers; ++i) {
			FogLayer layer = fogLayers[i];
			float opacity = fogOpacity(layer, distanceToEye, elevation(world), elevation(direction));
			result += ${additive ? '-color' : '(layer.color.rgb - color)'} * (opacity * layer.color.w);
		}

		for (int i = volumes - 1; i >= 0; --i) {
			FogVolume volume = fogVolumes[i];
			float span = mistLength(volume, world - ray, direction, distanceToEye);
			result = ${additive ? 'result * exp(-span * volume.color.a)' : 'mix(volume.color.rgb, result, exp(-span * volume.color.a))'};
		}
		return result;
	}
`;
