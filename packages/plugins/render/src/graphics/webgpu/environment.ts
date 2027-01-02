import { FogMode } from '@dark-star/graphics';

import { loopCount, type ViewFeatures } from '../view-features';

/** Linear ambient illumination and view-space attenuation shared by all WGSL materials. */
export const environmentShader = (features?: ViewFeatures, additive = false) => /* wgsl */ `
	fn elevation(value: vec3f) -> f32 {
		return ${features ? (features.zUp ? 'value.z' : 'value.y') : 'select(value.y, value.z, view.cameraRay.w != 0.0)'};
	}

	fn ambientLight(normal: vec3f) -> vec3f {
		if (${features ? !features.hemisphere : 'view.ambientSky.w == 0.0'}) {
			return view.ambientSky.rgb;
		}
		let up = clamp(elevation(normal), -1.0, 1.0);
		let pole = select(view.ambientSky.rgb, view.ambientGround.rgb, up < 0.0);
		return mix(view.ambientHorizon.rgb, pole, abs(up));
	}

	// Integrate exponential density along the ray after the clear interval.
	// Starting from the lower endpoint keeps the exponential ratio bounded.
	fn fogOpacity(layer: FogLayer, distanceToEye: f32, height: f32, slope: f32) -> f32 {
		let span = max(0.0, distanceToEye - layer.curve.y);
		var depth = span * layer.curve.z;
		if (layer.curve.x == ${FogMode.Linear}.0) {
			return min(1.0, depth);
		}
		if (layer.curve.w > 0.0) {
			let rise = slope * span;
			let low = height - max(rise, 0.0);
			let gradient = abs(rise) * layer.curve.w;
			var mean = 1.0;
			if (gradient >= 0.001) {
				mean = (1.0 - exp(-gradient)) / gradient;
			}
			depth *= exp(clamp((layer.height.x - low) * layer.curve.w, -60.0, 60.0)) * mean;
		}
		if (layer.curve.x == ${FogMode.ExponentialSquared}.0) {
			depth *= depth;
		}
		return 1.0 - exp(-depth);
	}

	// Clip the chord or slab interval to the segment ending at this surface.
	fn mistLength(volume: FogVolume, origin: vec3f, direction: vec3f, limit: f32) -> f32 {
		let offset = origin - volume.center.xyz;
		let radius = volume.center.w;
		if (${features?.axisAligned ? 'false' : 'radius > 0.0'}) {
			let t = -dot(offset, direction);
			let nearest = offset + t * direction;
			let chord = sqrt(max(0.0, radius * radius - dot(nearest, nearest)));
			return max(0.0, min(limit, t + chord) - max(0.0, t - chord));
		}

		let p = ${features?.axisAligned ? 'offset' : 'rotate(volume.rotation, offset)'};
		let d = ${features?.axisAligned ? 'direction' : 'rotate(volume.rotation, direction)'};
		let flatAxes = abs(d) < vec3f(1e-8);
		let extent = volume.extent.xyz;
		let reciprocal = vec3f(1.0) / select(d, vec3f(1.0), flatAxes);
		let a = (-extent - p) * reciprocal;
		let b = (extent - p) * reciprocal;
		let lo = select(min(a, b), vec3f(0.0), flatAxes);
		let hi = select(max(a, b), select(vec3f(0.0), vec3f(limit), abs(p) <= extent), flatAxes);
		let entry = max(0.0, max(lo.x, max(lo.y, lo.z)));
		let exitPoint = min(limit, min(hi.x, min(hi.y, hi.z)));
		return max(0.0, exitPoint - entry);
	}

	fn applyFog(color: vec3f, world: vec3f) -> vec3f {
		let layers = ${loopCount(features?.layers, 'i32(view.ambientGround.w)')};
		let volumes = ${loopCount(features?.volumes, 'i32(view.ambientHorizon.w)')};
		if (layers == 0 && volumes == 0) {
			return color;
		}

		var ray = world - view.eye.xyz;
		if (${features?.orthographic ?? 'view.eye.w != 0.0'}) {
			ray = view.cameraRay.xyz * dot(view.cameraRay.xyz, ray);
		}
		let distanceToEye = length(ray);
		let direction = ray / max(distanceToEye, 1e-8);
		var result = color;
		for (var i = 0; i < layers; i++) {
			let layer = view.fogLayers[i];
			let opacity = fogOpacity(layer, distanceToEye, elevation(world), elevation(direction));
			result += ${additive ? '-color' : '(layer.color.rgb - color)'} * (opacity * layer.color.w);
		}

		for (var i = volumes - 1; i >= 0; i--) {
			let volume = view.fogVolumes[i];
			let span = mistLength(volume, world - ray, direction, distanceToEye);
			result = ${additive ? 'result * exp(-span * volume.color.a)' : 'mix(volume.color.rgb, result, exp(-span * volume.color.a))'};
		}
		return result;
	}
`;
