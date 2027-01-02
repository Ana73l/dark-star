import { AlphaMode } from '../../model';
import { ShadowPass } from '../../shadows/directional-shadows';
import { MAX_DIRECTIONAL_LIGHTS, MAX_FOG_LAYERS, MAX_FOG_VOLUMES, MAX_LOCAL_LIGHTS } from '../frame';
import { fullLayout, type InstanceLayout } from '../instance-layout';
import { MaterialTexture, MeshAttribute, MIN_UV_SINE_SQUARED, type MeshShader } from '../mesh-layout';
import type { ViewFeatures } from '../view-features';
import { environmentShader } from './environment';
import { lightingShader } from './lighting';

/** Downsamples one texture level by sampling it in linear color space. */
export const mipShader = `
	@group(0) @binding(0) var source: texture_2d<f32>;
	@group(0) @binding(1) var linearSampler: sampler;
	struct Vertex {
		@builtin(position) position: vec4f,
		@location(0) uv: vec2f,
	};

	@vertex fn vertex(@builtin(vertex_index) index: u32) -> Vertex {
		let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
		return Vertex(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
	}

	@fragment fn fragment(in: Vertex) -> @location(0) vec4f {
		return textureSampleLevel(source, linearSampler, in.uv, 0.0);
	}
`;

/** @internal Bind the scene's existing camera buffer at the group used by the active pipeline. */
export const viewUniforms = (group: number) => `
	struct FogLayer {
		color: vec4f,
		curve: vec4f,
		height: vec4f
	}
	struct FogVolume {
		center: vec4f,
		extent: vec4f,
		rotation: vec4f,
		color: vec4f
	}
	struct DirectionalLight {
		axis: vec4f,
		energy: vec4f
	}
	struct LocalLight {
		position: vec4f,
		energy: vec4f,
		axis: vec4f
	}
	struct View {
		viewProjection: mat4x4f,
		eye: vec4f,
		light: vec4f,
		radiance: vec4f,
		cameraRay: vec4f,
		ambientSky: vec4f,
		ambientGround: vec4f,
		ambientHorizon: vec4f,
		fogLayers: array<FogLayer, ${MAX_FOG_LAYERS}>,
		fogVolumes: array<FogVolume, ${MAX_FOG_VOLUMES}>,
		extraDirections: array<DirectionalLight, ${MAX_DIRECTIONAL_LIGHTS - 1}>,
		localLights: array<LocalLight, ${MAX_LOCAL_LIGHTS}>
	}

	@group(${group}) @binding(0) var<uniform> view: View;

	fn rotate(q: vec4f, p: vec3f) -> vec3f {
		let t = 2.0 * cross(q.xyz, p);
		return p + q.w * t + cross(q.xyz, t);
	}
`;

const uniforms = `${viewUniforms(0)}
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

		@group(1) @binding(0) var<uniform> draw: Draw;
`;

/** Binding after the material uniform and five texture/sampler pairs. */
export const BONE_BINDING = 11;

/** Match the affine rows and integer addressing used by the WebGL vertex stage. */
const bones = (count: MeshShader['influenceCount']) => `
	@group(1) @binding(${BONE_BINDING}) var boneMap: texture_2d<f32>;

	fn boneRow(at: u32) -> vec4f {
		let rowShift = u32(draw.flags.w);
		let columnMask = (1u << rowShift) - 1u;
		return textureLoad(boneMap, vec2u(at & columnMask, at >> rowShift), 0);
	}

	fn bone(at: u32) -> mat3x4f {
		return mat3x4f(boneRow(at), boneRow(at + 1u), boneRow(at + 2u));
	}

	${count > 1 ? `
	fn pose(base: u32, joints: vec${count}u, weights: vec${count}f) -> mat3x4f {
		var result = bone(base + joints.x * 3u) * weights.x;
		if (weights.y > 0.0) {
			result += bone(base + joints.y * 3u) * weights.y;
		}
		${count === 4 ? `
		if (weights.z > 0.0) {
			result += bone(base + joints.z * 3u) * weights.z;
		}
		if (weights.w > 0.0) {
			result += bone(base + joints.w * 3u) * weights.w;
		}` : ''}
		return result;
	}` : ''}
`;

const attributes = [
	['position', 'vec3f'],
	['normal', 'vec3f'],
	['uv0', 'vec2f'],
	['uv1', 'vec2f'],
	['color', 'vec4f']
] as const;

const maps = ['base', 'metal', 'normal', 'occlusion', 'emissive'] as const;

const directLighting = (features?: ViewFeatures) => `
		let s = surfaceLighting(n, input.world, color.rgb, factors);
		var direct = vec3f(0.0);
		if (${features?.sun ?? 'view.light.w > 0.0'}) {
			direct = directLight(s, view.light.xyz, view.radiance.rgb);
		}
`;

const cascadeIndex = (count: number): string => {
	let index = String(count - 1);
	for (let i = count - 2; i >= 0; i--) {
		index = `select(${index}, ${i}, depth <= splits.${'xyz'[i]})`;
	}

	return index;
};

/** @internal Generate the cascade, filter and transition logic shared by every directional shadow receiver. */
export const shadows = (features?: ViewFeatures) => {
	const cascades = features?.cascades ?? 4;
	const filter = features ? features.filter + '.0' : 'params.w';

	return `
	struct Shadows {
		matrices: array<mat4x4f, 4>,
		splits: vec4f,
		params: vec4f,
		blendStarts: vec4f,
		filterSteps: vec4f
	}
	@group(2) @binding(0) var<uniform> shadow: Shadows;
	@group(2) @binding(1) var shadowMaps: texture_depth_2d_array;
	@group(2) @binding(2) var shadowSampler: sampler_comparison;

	fn filterDepth(layer: i32, coord: vec3f, stride: f32) -> f32 {
		let params = shadow.params;
		// A linear comparison sampler filters four depth tests in one lookup.
		// Snap hard shadows to a texel center so they use only one result.
		if (${filter} < 1.0 || stride == 0.0) {
			let center = (floor(coord.xy / params.z) + 0.5) * params.z;
			let uv = select(coord.xy, center, ${filter} < 1.0);
			return textureSampleCompareLevel(shadowMaps, shadowSampler, uv, layer, coord.z - params.x);
		}
		let width = select(select(5, 3, ${filter} < 3.0), 2, ${filter} < 2.0);
		let spacing = stride * params.z;
		let center = f32(width - 1) * 0.5;
		var sum = 0.0;
		for (var y = 0; y < width; y++) {
			for (var x = 0; x < width; x++) {
				let uv = coord.xy + (vec2f(f32(x), f32(y)) - center) * spacing;
				sum += textureSampleCompareLevel(shadowMaps, shadowSampler, uv, layer, coord.z - params.x);
			}
		}
		return sum / f32(width * width);
	}

	fn sampleCascade(layer: i32, receiver: vec4f, spread: f32) -> f32 {
		let params = shadow.params;
		let clip = shadow.matrices[layer] * receiver;
		let coord = clip.xyz * vec3f(0.5, -0.5, 0.5) + 0.5;
		if (any(coord < vec3f(0)) || any(coord > vec3f(1))) {
			return 1.0;
		}

		// Blend stationary kernels. Moving the taps with the camera makes
		// fine silhouettes crawl across otherwise stationary surfaces.
		let base = select(1.0, 0.0, ${filter} < 2.0);
		if (spread <= 0.0 || ${filter} < 1.0 || shadow.filterSteps[layer] == base) {
			return filterDepth(layer, coord, base);
		}
		let wide = filterDepth(layer, coord, shadow.filterSteps[layer]);
		if (spread >= 1.0) {
			return wide;
		}
		return mix(filterDepth(layer, coord, base), wide, spread);
	}

	fn visibility(world: vec3f, n: vec3f, receives: f32) -> f32 {
		let depth = dot(world - view.eye.xyz, view.cameraRay.xyz);
		let splits = shadow.splits;
		if (receives < 0.5 || depth >= splits.w) {
			return 1.0;
		}

		let layer = ${cascadeIndex(cascades)};
		let receiver = vec4f(world + n * shadow.params.y, 1);
		let start = shadow.blendStarts[layer];
		let endDepth = splits[layer];
		// Reach the next map's world-space softness as the overlap begins.
		let spread = select(0.0, smoothstep(start - (endDepth - start), start, depth), endDepth < splits.w);
		let current = sampleCascade(layer, receiver, spread);
		if (depth <= start) {
			return current;
		}

		// Unused splits repeat the range limit, including in the generic shader.
		var nextVisibility = 1.0;
		if (endDepth < splits.w) {
			nextVisibility = sampleCascade(layer + 1, receiver, 0.0);
		}
		return mix(current, nextVisibility, smoothstep(start, endDepth, depth));
	}
`;
};

/** Emits only the vertex inputs, varyings, and material operations used by a pipeline. */
export const webGpuShader = (
	shader: MeshShader,
	layout: InstanceLayout = fullLayout,
	pass: ShadowPass = ShadowPass.Off,
	features?: ViewFeatures
): string => {
	const lighting = directLighting(features);
	const depth = pass === ShadowPass.Depth;
	const receive = pass === ShadowPass.Receive;
	if (depth) {
		shader = { ...shader, unlit: true };
	}
	const hasAttribute = (slot: number) => (shader.attributes & (1 << slot)) !== 0;
	const hasTexture = (slot: number) => (shader.textures & (1 << slot)) !== 0;
	const uv = (slot: number) =>
		(shader.secondaryUvs & (1 << slot)) !== 0 ? 'input.uv1' : 'input.uv0';
	const sample = (slot: number) =>
		`textureSample(${maps[slot]}Map, ${maps[slot]}Sampler, ${uv(slot)})`;
	const rotation = !shader.translationOnly && layout.rotation >= 0;
	const scale = !shader.translationOnly && layout.scale >= 0;
	const tint = shader.tinted && layout.tint >= 0;
	const { influenceCount } = shader;
	const pose = (frame: string) => {
		const base = `palette + u32(frames.${frame})`;
		if (influenceCount === 1) {
			return `bone(${base} + joints.x * 3u)`;
		}

		return influenceCount ? `pose(${base}, joints, weights)` : `bone(${base})`;
	};
	const winding = shader.animated ? 'orientation' : 'draw.emission.w';
	const normal = shader.animated
		? 'normal * mat3x3f(cofactor, cross(c, a), cross(a, b)) * orientation'
		: shader.identityNode ? 'normal' : '(draw.nodeNormal * vec4f(normal, 0)).xyz';
	const transform = (value: string, operation: string) => {
		const scaled = scale ? value + operation + 'scale' : value;
		return rotation ? 'rotate(rotation, ' + scaled + ')' : scaled;
	};
	const color = hasAttribute(MeshAttribute.Color);
	const vertexColor = color || shader.tinted;
	const face = (!shader.unlit && shader.doubleSided) || shader.varyingWinding;
	const fragments = [
		shader.varyingWinding && !shader.doubleSided ? 'if (!front) { discard; }' : '',
		shader.alpha === AlphaMode.Mask ? 'if (color.a < draw.options.z) { discard; }' : ''
	].join('\n');
	const alpha = shader.alpha === AlphaMode.Blend ? 'color.a' : '1.0';
	const applyTexture = (slot: number, channels: string, value: string) =>
		hasTexture(slot) ? `${value} * ${sample(slot)}${channels}` : value;
	const normalMapping = hasTexture(MaterialTexture.Normal)
		? `
		let coords = ${uv(MaterialTexture.Normal)};
		let dx = dpdx(input.world);
		let dy = dpdy(input.world);
		let tx = dpdx(coords);
		let ty = dpdy(coords);
		let unpacked = ${sample(MaterialTexture.Normal)}.xyz * 2.0 - 1.0;
		let det = tx.x * ty.y - tx.y * ty.x;
		if (det * det > ${MIN_UV_SINE_SQUARED} * dot(tx, tx) * dot(ty, ty)) {
			let t = normalize(dx * ty.y - dy * tx.y) * sign(det);
			let b = normalize(dy * tx.x - dx * ty.x) * sign(det);
			n = normalize(mat3x3f(t, b, n) * vec3f(unpacked.xy * draw.surface.z, unpacked.z));
		}`
		: '';
	const litFragment = `
		${normalMapping ? 'var' : 'let'} n = normalize(input.normal)${shader.doubleSided ? ' * select(-1.0, 1.0, front)' : ''};
		${receive ? 'let receiverNormal = n;' : ''}
		${normalMapping}
		let factors = ${applyTexture(MaterialTexture.MetallicRoughness, '.bg', 'draw.surface.xy')};
		let occlusion = ${
			hasTexture(MaterialTexture.Occlusion)
				? `mix(1.0, ${sample(MaterialTexture.Occlusion)}.r, draw.surface.w)`
				: '1.0'
		};
		let emitted = ${applyTexture(MaterialTexture.Emissive, '.rgb', 'draw.emission.rgb')};
		${fragments}
		${lighting}
		${receive ? 'direct *= visibility(input.world, receiverNormal, input.receives);' : ''}
		if (${features?.additional ?? 'view.light.w > 1.0 || view.radiance.w > 0.0'}) {
			direct += additionalLights(s, input.world);
		}
		let shaded = direct + color.rgb * ambientLight(n) * occlusion + emitted;
	`;

	return `
	${uniforms}
	${shader.animated ? bones(influenceCount) : ''}
	${environmentShader(features)}
	${shader.unlit ? '' : lightingShader}
	${receive ? shadows(features) : ''}
	${maps
		.map((name, slot) =>
			hasTexture(slot)
				? `
		@group(1) @binding(${slot * 2 + 1}) var ${name}Map: texture_2d<f32>;
		@group(1) @binding(${slot * 2 + 2}) var ${name}Sampler: sampler;
	`
				: ''
		)
		.join('\n')}

	struct Vertex {
		@builtin(position) clip: vec4f,
		@location(0) world: vec3f,
		${!shader.unlit ? '@location(1) normal: vec3f,' : ''}
		${hasAttribute(MeshAttribute.Uv0) ? '@location(2) uv0: vec2f,' : ''}
		${hasAttribute(MeshAttribute.Uv1) ? '@location(3) uv1: vec2f,' : ''}
		${vertexColor ? '@location(4) color: vec4f,' : ''}
		${receive ? '@location(6) @interpolate(flat) receives: f32,' : ''}
		${shader.varyingWinding ? '@location(5) @interpolate(flat) winding: f32,' : ''}
	}

	@vertex fn vertex(
		${attributes
			.map(([name, type], slot) =>
				hasAttribute(slot) ? `@location(${slot}) ${name}: ${type},` : ''
			)
			.join('\n')}
		@location(5) translation: vec3f,
		${shader.animated ? '@location(10) frames: vec3f,' : ''}
		${influenceCount === 1 ? '@location(11) joints: vec2u,' : ''}
		${influenceCount > 1 ? `@location(11) joints: vec${influenceCount}u, @location(12) weights: vec${influenceCount}f,` : ''}
		${rotation ? '@location(6) rotation: vec4f,' : ''}
		${scale ? '@location(7) scale: vec3f,' : ''}
		${receive ? '@location(9) receives: f32,' : ''}
		${tint ? (layout.tintWidth === 3 ? '@location(8) rgb: vec3f,' : '@location(8) tint: vec4f,') : ''}
	) -> Vertex {
		${shader.tinted && !tint ? 'let tint = vec4f(1);' : ''}
		${tint && layout.tintWidth === 3 ? 'let tint = vec4f(rgb, 1);' : ''}
		${shader.animated ? `
		let palette = u32(draw.flags.z);
		var matrix = ${pose('x')};
		if (frames.z > 0.0) {
			matrix += (${pose('y')} - matrix) * frames.z;
		}
		let local = vec4f(position, 1) * matrix;
		let a = matrix[0].xyz;
		let b = matrix[1].xyz;
		let c = matrix[2].xyz;
		let cofactor = cross(b, c);
		let orientation = select(1.0, -1.0, dot(a, cofactor) < 0.0);
		` : `let local = ${shader.identityNode ? 'position' : '(draw.node * vec4f(position, 1)).xyz'};`}
		let world = translation + ${transform('local', ' * ')};
		let clip = view.viewProjection * vec4f(world, 1);
		var output: Vertex;
		output.clip = vec4f(clip.xy, (clip.z + clip.w) * 0.5, clip.w);
		output.world = world;
		${receive ? 'output.receives = receives;' : ''}
		${
			!shader.unlit
				? `
			let localNormal = ${normal};
			output.normal = ${transform('localNormal', ' / ')};
		`
				: ''
		}
		${hasAttribute(MeshAttribute.Uv0) ? 'output.uv0 = uv0;' : ''}
		${hasAttribute(MeshAttribute.Uv1) ? 'output.uv1 = uv1;' : ''}
		${vertexColor ? `output.color = ${color && shader.tinted ? 'color * tint' : color ? 'color' : 'tint'};` : ''}
		${shader.varyingWinding ? `output.winding = ${winding}${scale ? ' * scale.x * scale.y * scale.z' : ''};` : ''}
		return output;
	}

	@fragment fn fragment(input: Vertex${face ? ', @builtin(front_facing) face: bool' : ''}) ${depth ? '' : '-> @location(0) vec4f'} {
		let color = ${applyTexture(MaterialTexture.BaseColor, '', 'draw.baseColor' + (vertexColor ? ' * input.color' : ''))};
		${face ? `let front = ${shader.varyingWinding ? 'face == (input.winding >= 0.0)' : 'face'};` : ''}
		${shader.unlit ? fragments : litFragment}
		${depth ? '' : `return vec4f(applyFog(${shader.unlit ? 'color.rgb' : 'shaded'}, input.world), ${alpha});`}
	}
	`;
};
