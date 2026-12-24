import { AlphaMode } from '../../model';
import { MAX_FOG_LAYERS, MAX_FOG_VOLUMES } from '../frame';
import { fullLayout, type InstanceLayout } from '../instance-layout';
import { MaterialTexture, MeshAttribute, type MeshShader } from '../mesh-layout';
import { environmentShader } from './environment';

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

const uniforms = `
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
		fogVolumes: array<FogVolume, ${MAX_FOG_VOLUMES}>
	}

	struct Draw {
		node: mat4x4f,
		nodeNormal: mat4x4f,
		baseColor: vec4f,
		surface: vec4f,
		emission: vec4f,
		uvSets: vec4f,
		options: vec4f
	}

	@group(0) @binding(0) var<uniform> view: View;
	@group(1) @binding(0) var<uniform> draw: Draw;

	fn rotate(q: vec4f, p: vec3f) -> vec3f {
		let t = 2.0 * cross(q.xyz, p);
		return p + q.w * t + cross(q.xyz, t);
	}
`;

const attributes = [
	['position', 'vec3f'],
	['normal', 'vec3f'],
	['uv0', 'vec2f'],
	['uv1', 'vec2f'],
	['color', 'vec4f']
] as const;

const maps = ['base', 'metal', 'normal', 'occlusion', 'emissive'] as const;

const lighting = `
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
`;

/** Emits only the vertex inputs, varyings, and material operations used by a pipeline. */
export const webGpuShader = (shader: MeshShader, layout: InstanceLayout = fullLayout): string => {
	const hasAttribute = (slot: number) => (shader.attributes & (1 << slot)) !== 0;
	const hasTexture = (slot: number) => (shader.textures & (1 << slot)) !== 0;
	const uv = (slot: number) =>
		(shader.secondaryUvs & (1 << slot)) !== 0 ? 'input.uv1' : 'input.uv0';
	const sample = (slot: number) =>
		`textureSample(${maps[slot]}Map, ${maps[slot]}Sampler, ${uv(slot)})`;
	const rotation = !shader.translationOnly && layout.rotation >= 0;
	const scale = !shader.translationOnly && layout.scale >= 0;
	const tint = shader.tinted && layout.tint >= 0;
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
		if (abs(det) > 0.000001) {
			let t = normalize(dx * ty.y - dy * tx.y) * sign(det);
			let b = normalize(dy * tx.x - dx * ty.x) * sign(det);
			n = normalize(mat3x3f(t, b, n) * vec3f(unpacked.xy * draw.surface.z, unpacked.z));
		}`
		: '';
	const litFragment = `
		${normalMapping ? 'var' : 'let'} n = normalize(input.normal)${shader.doubleSided ? ' * select(-1.0, 1.0, front)' : ''};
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
		let shaded = direct + color.rgb * ambientLight(n) * occlusion + emitted;
	`;

	return `
	${uniforms}
	${environmentShader}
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
		${shader.varyingWinding ? '@location(5) @interpolate(flat) winding: f32,' : ''}
	}

	@vertex fn vertex(
		${attributes
			.map(([name, type], slot) =>
				hasAttribute(slot) ? `@location(${slot}) ${name}: ${type},` : ''
			)
			.join('\n')}
		@location(5) translation: vec3f,
		${rotation ? '@location(6) rotation: vec4f,' : ''}
		${scale ? '@location(7) scale: vec3f,' : ''}
		${tint ? (layout.tintWidth === 3 ? '@location(8) rgb: vec3f,' : '@location(8) tint: vec4f,') : ''}
	) -> Vertex {
		${shader.tinted && !tint ? 'let tint = vec4f(1);' : ''}
		${tint && layout.tintWidth === 3 ? 'let tint = vec4f(rgb, 1);' : ''}
		let local = ${shader.identityNode ? 'position' : '(draw.node * vec4f(position, 1)).xyz'};
		let world = translation + ${transform('local', ' * ')};
		let clip = view.viewProjection * vec4f(world, 1);
		var output: Vertex;
		output.clip = vec4f(clip.xy, (clip.z + clip.w) * 0.5, clip.w);
		output.world = world;
		${
			!shader.unlit
				? `
			let localNormal = ${shader.identityNode ? 'normal' : '(draw.nodeNormal * vec4f(normal, 0)).xyz'};
			output.normal = ${transform('localNormal', ' / ')};
		`
				: ''
		}
		${hasAttribute(MeshAttribute.Uv0) ? 'output.uv0 = uv0;' : ''}
		${hasAttribute(MeshAttribute.Uv1) ? 'output.uv1 = uv1;' : ''}
		${vertexColor ? `output.color = ${color && shader.tinted ? 'color * tint' : color ? 'color' : 'tint'};` : ''}
		${shader.varyingWinding ? (scale ? 'output.winding = draw.emission.w * scale.x * scale.y * scale.z;' : 'output.winding = draw.emission.w;') : ''}
		return output;
	}

	@fragment fn fragment(input: Vertex${face ? ', @builtin(front_facing) face: bool' : ''}) -> @location(0) vec4f {
		let color = ${applyTexture(MaterialTexture.BaseColor, '', 'draw.baseColor' + (vertexColor ? ' * input.color' : ''))};
		${face ? `let front = ${shader.varyingWinding ? 'face == (input.winding >= 0.0)' : 'face'};` : ''}
		${shader.unlit ? fragments : litFragment}
		return vec4f(applyFog(${shader.unlit ? 'color.rgb' : 'shaded'}, input.world), ${alpha});
	}
	`;
};
