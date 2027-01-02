import { AlphaMode } from '../../model';
import { ShadowPass } from '../../shadows/directional-shadows';
import { MAX_DIRECTIONAL_LIGHTS, MAX_FOG_LAYERS, MAX_FOG_VOLUMES, MAX_LOCAL_LIGHTS } from '../frame';
import { MeshAttribute, MIN_UV_SINE_SQUARED, type MeshShader } from '../mesh-layout';
import type { ViewFeatures } from '../view-features';
import { environmentShader } from './environment';
import { lightingShader } from './lighting';

/** @internal The same camera buffer supplies mesh and particle fragments. */
export const glViewUniforms = `
	struct FogLayer {
		vec4 color;
		vec4 curve;
		vec4 height;
	};
	struct FogVolume {
		vec4 center;
		vec4 extent;
		vec4 rotation;
		vec4 color;
	};
	struct DirectionalLight {
		vec4 axis;
		vec4 energy;
	};
	struct LocalLight {
		vec4 position;
		vec4 energy;
		vec4 axis;
	};
	layout(std140) uniform View {
		mat4 viewProjection;
		vec4 eye;
		vec4 light;
		vec4 radiance;
		vec4 cameraRay;
		vec4 ambientSky;
		vec4 ambientGround;
		vec4 ambientHorizon;
		FogLayer fogLayers[${MAX_FOG_LAYERS}];
		FogVolume fogVolumes[${MAX_FOG_VOLUMES}];
		DirectionalLight extraDirections[${MAX_DIRECTIONAL_LIGHTS - 1}];
		LocalLight localLights[${MAX_LOCAL_LIGHTS}];
	};

`;

const glUniforms = `
	${glViewUniforms}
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

export const GL_TEXTURE_NAMES = [
	'baseMap',
	'metalMap',
	'normalMap',
	'occlusionMap',
	'emissiveMap'
] as const;

// Three adjacent RGBA texels form a transposed affine matrix. Address each
// row independently since the matrix can cross a texture row boundary.
const glVertex = `
#if ANIMATED
	layout(location=10) in vec3 frames;
	uniform highp sampler2D boneMap;
#if INFLUENCES == 1
	layout(location=11) in uvec2 joints;
#elif INFLUENCES == 2
	layout(location=11) in uvec2 joints;
	layout(location=12) in vec2 weights;
#elif INFLUENCES == 4
	layout(location=11) in uvec4 joints;
	layout(location=12) in vec4 weights;
#endif

	vec4 boneRow(int at) {
		int rowShift = int(flags.w);
		int columnMask = (1 << rowShift) - 1;
		return texelFetch(boneMap, ivec2(at & columnMask, at >> rowShift), 0);
	}

	mat3x4 bone(int at) {
		return mat3x4(boneRow(at), boneRow(at + 1), boneRow(at + 2));
	}

	mat3x4 pose(int base) {
#if INFLUENCES == 1
		return bone(base + int(joints.x) * 3);
#elif INFLUENCES > 1
		mat3x4 result = bone(base + int(joints.x) * 3) * weights.x;
		if (weights.y > 0.0) {
			result += bone(base + int(joints.y) * 3) * weights.y;
		}
#if INFLUENCES == 4
		if (weights.z > 0.0) {
			result += bone(base + int(joints.z) * 3) * weights.z;
		}
		if (weights.w > 0.0) {
			result += bone(base + int(joints.w) * 3) * weights.w;
		}
#endif
		return result;
#else
		return bone(base);
#endif
	}
#endif

	layout(location=0) in vec3 position;
	out vec3 vWorld;
#if RECEIVE_SHADOW
	layout(location=9) in float receives;
	// Every vertex of an instance carries the same flag. Flat interpolation
	// would force a more expensive provoking-vertex path on some GL drivers.
	out float vReceives;
#endif
#if !UNLIT
	layout(location=1) in vec3 normal;
	out vec3 vNormal;
#endif
#if UV0
	layout(location=2) in vec2 uv0;
	out vec2 vUv0;
#endif
#if UV1
	layout(location=3) in vec2 uv1;
	out vec2 vUv1;
#endif
#if VERTEX_COLOR
	layout(location=4) in vec4 color;
#endif
	layout(location=5) in vec3 translation;
#if !TRANSLATION_ONLY
	layout(location=6) in vec4 rotation;
	layout(location=7) in vec3 scale;
#endif
#if TINTED
	layout(location=8) in vec4 tint;
#endif
#if VERTEX_COLOR || TINTED
	out vec4 vColor;
#endif
#if VARYING_WINDING
	flat out float vWinding;
#endif

	vec3 rotate(vec4 q, vec3 p) {
		vec3 t = 2.0 * cross(q.xyz, p);
		return p + q.w * t + cross(q.xyz, t);
	}

	void main() {
#if ANIMATED
		int palette = int(flags.z);
		mat3x4 transform = pose(palette + int(frames.x));
		if (frames.z > 0.0) {
			transform += (pose(palette + int(frames.y)) - transform) * frames.z;
		}
		vec3 local = vec4(position, 1.0) * transform;
		vec3 a = transform[0].xyz;
		vec3 b = transform[1].xyz;
		vec3 c = transform[2].xyz;
		vec3 cofactor = cross(b, c);
		float orientation = dot(a, cofactor) < 0.0 ? -1.0 : 1.0;
#elif IDENTITY_NODE
		vec3 local = position;
#else
		vec3 local = (node * vec4(position, 1.0)).xyz;
#endif
#if TRANSLATION_ONLY
		vec3 world = translation + local;
#else
		vec3 world = translation + rotate(rotation, local * scale);
#endif
		gl_Position = viewProjection * vec4(world, 1.0);
		vWorld = world;
#if RECEIVE_SHADOW
		vReceives = receives;
#endif
#if !UNLIT
#if ANIMATED
		vec3 localNormal = normal * mat3(cofactor, cross(c, a), cross(a, b)) * orientation;
#elif IDENTITY_NODE
		vec3 localNormal = normal;
#else
		vec3 localNormal = (nodeNormal * vec4(normal, 0.0)).xyz;
#endif
#if TRANSLATION_ONLY
		vNormal = localNormal;
#else
		vNormal = rotate(rotation, localNormal / scale);
#endif
#endif
#if UV0
		vUv0 = uv0;
#endif
#if UV1
		vUv1 = uv1;
#endif
#if VERTEX_COLOR && TINTED
		vColor = color * tint;
#elif VERTEX_COLOR
		vColor = color;
#elif TINTED
		vColor = tint;
#endif
#if VARYING_WINDING
#if ANIMATED
		vWinding = orientation * scale.x * scale.y * scale.z;
#else
		vWinding = emission.w * scale.x * scale.y * scale.z;
#endif
#endif
	}
`;

export const glSrgb = `
	vec3 encodeSrgb(vec3 color) {
		vec3 c = clamp(color, 0.0, 1.0);
		return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
			step(vec3(0.0031308), c));
	}
`;

const cascadeIndex = (count: number): string => {
	let index = String(count - 1);
	for (let i = count - 2; i >= 0; i--) {
		index = `depth <= splits.${'xyz'[i]} ? ${i} : ${index}`;
	}

	return index;
};

/** @internal Generate the cascade, filter and transition logic shared by every directional shadow receiver. */
export const glShadows = (features?: ViewFeatures) => {
	const cascades = features?.cascades ?? 4;
	const filter = features ? features.filter + '.0' : 'params.w';

	return `
	layout(std140) uniform Shadows {
		mat4 sunMatrix[4];
		vec4 splits;
		vec4 params;
		vec4 blendStarts;
		vec4 filterSteps;
	};
	uniform highp sampler2DArrayShadow shadowMaps;

	float filterDepth(int layer, vec3 coord, float stride) {
		// A linear comparison sampler filters four depth tests in one lookup.
		// Snap hard shadows to a texel center so they use only one result.
		if (${filter} < 1.0 || stride == 0.0) {
			vec2 uv = ${filter} < 1.0 ? (floor(coord.xy / params.z) + 0.5) * params.z : coord.xy;
			return texture(shadowMaps, vec4(uv, float(layer), coord.z - params.x));
		}
		int width = ${filter} < 2.0 ? 2 : (${filter} < 3.0 ? 3 : 5);
		float spacing = stride * params.z;
		float center = float(width - 1) * 0.5;
		float sum = 0.0;
		for (int y = 0; y < width; ++y) {
			for (int x = 0; x < width; ++x) {
				vec2 uv = coord.xy + (vec2(x, y) - center) * spacing;
				sum += texture(shadowMaps, vec4(uv, float(layer), coord.z - params.x));
			}
		}
		return sum / float(width * width);
	}

	float sampleCascade(int layer, vec4 receiver, float spread) {
		vec3 coord = (sunMatrix[layer] * receiver).xyz * 0.5 + 0.5;
		if (any(lessThan(coord, vec3(0.0))) || any(greaterThan(coord, vec3(1.0)))) {
			return 1.0;
		}

		// Blend stationary kernels. Moving the taps with the camera makes
		// fine silhouettes crawl across otherwise stationary surfaces.
		float base = ${filter} < 2.0 ? 0.0 : 1.0;
		if (spread <= 0.0 || ${filter} < 1.0 || filterSteps[layer] == base) {
			return filterDepth(layer, coord, base);
		}
		float wide = filterDepth(layer, coord, filterSteps[layer]);
		if (spread >= 1.0) {
			return wide;
		}
		return mix(filterDepth(layer, coord, base), wide, spread);
	}

	float visibility(vec3 vWorld, vec3 n, float vReceives) {
		float depth = dot(vWorld - eye.xyz, cameraRay.xyz);
		if (vReceives < 0.5 || depth >= splits.w) {
			return 1.0;
		}

		int layer = ${cascadeIndex(cascades)};
		vec4 receiver = vec4(vWorld + n * params.y, 1.0);
		float start = blendStarts[layer];
		float endDepth = splits[layer];
		// Reach the next map's world-space softness as the overlap begins.
		float spread = endDepth < splits.w ? smoothstep(start - (endDepth - start), start, depth) : 0.0;
		float current = sampleCascade(layer, receiver, spread);
		if (depth <= start) {
			return current;
		}

		// Unused splits repeat the range limit, including in the generic shader.
		float nextVisibility = 1.0;
		if (endDepth < splits.w) {
			nextVisibility = sampleCascade(layer + 1, receiver, 0.0);
		}
		return mix(current, nextVisibility, smoothstep(start, endDepth, depth));
	}
`;
};

const glFragment = (features?: ViewFeatures) => `
	${environmentShader(features)}
	in vec3 vWorld;
#if RECEIVE_SHADOW
	in float vReceives;
	${glShadows(features)}
#endif
#if !UNLIT
	${lightingShader}
	in vec3 vNormal;
#endif
#if UV0
	in vec2 vUv0;
#endif
#if UV1
	in vec2 vUv1;
#endif
#if VERTEX_COLOR || TINTED
	in vec4 vColor;
#endif
#if VARYING_WINDING
	flat in float vWinding;
#endif
	out vec4 outColor;

	void main() {
		vec4 color = baseColor;
#if VERTEX_COLOR || TINTED
		color *= vColor;
#endif
#if BASE_TEXTURE
		color *= texture(baseMap, BASE_UV);
#endif
#if VARYING_WINDING
		bool front = gl_FrontFacing == (vWinding >= 0.0);
#else
		bool front = gl_FrontFacing;
#endif

#if !UNLIT
		vec3 n = normalize(vNormal);
#if DOUBLE_SIDED
		n *= front ? 1.0 : -1.0;
#endif
#if RECEIVE_SHADOW
		// Changing normal-map mips must never move a receiver in the depth map.
		vec3 receiverNormal = n;
#endif
#if NORMAL_TEXTURE
		vec2 coords = NORMAL_UV;
		vec3 dx = dFdx(vWorld);
		vec3 dy = dFdy(vWorld);
		vec2 tx = dFdx(coords);
		vec2 ty = dFdy(coords);
		vec3 m = texture(normalMap, coords).xyz * 2.0 - 1.0;
		float det = tx.x * ty.y - tx.y * ty.x;

		if (det * det > ${MIN_UV_SINE_SQUARED} * dot(tx, tx) * dot(ty, ty)) {
			vec3 t = normalize(dx * ty.y - dy * tx.y) * sign(det);
			vec3 b = normalize(dy * tx.x - dx * ty.x) * sign(det);
			n = normalize(mat3(t, b, n) * vec3(m.xy * surface.z, m.z));
		}
#endif
		vec2 factors = surface.xy;
#if METAL_TEXTURE
		factors *= texture(metalMap, METAL_UV).bg;
#endif
		float occlusion = 1.0;
#if OCCLUSION_TEXTURE
		occlusion = mix(1.0, texture(occlusionMap, OCCLUSION_UV).r, surface.w);
#endif
		vec3 emitted = emission.rgb;
#if EMISSIVE_TEXTURE
		emitted *= texture(emissiveMap, EMISSIVE_UV).rgb;
#endif
#endif

#if VARYING_WINDING && !DOUBLE_SIDED
		if (!front) {
			discard;
		}
#endif
#if ALPHA_MASK
		if (color.a < options.z) {
			discard;
		}
#endif

#if ALPHA_BLEND
		float alpha = color.a;
#else
		float alpha = 1.0;
#endif
#if UNLIT
		outColor = vec4(color.rgb, alpha);
#else
		float metallic = clamp(factors.x, 0.0, 1.0);
		float roughness = clamp(factors.y, 0.045, 1.0);
		SurfaceLighting s = surfaceLighting(n, vWorld, color.rgb, metallic, roughness);
		vec3 direct = vec3(0.0);
		if (${features?.sun ?? 'light.w > 0.0'}) {
			direct = directLight(s, light.xyz, radiance.rgb);
#if RECEIVE_SHADOW
			direct *= visibility(vWorld, receiverNormal, vReceives);
#endif
		}
		if (${features?.additional ?? 'light.w > 1.0 || radiance.w > 0.0'}) {
			direct += additionalLights(s, vWorld);
		}
		outColor = vec4(direct + color.rgb * ambientLight(n) * occlusion + emitted, alpha);
#endif
#if !DEPTH_ONLY
		outColor.rgb = applyFog(outColor.rgb, vWorld);
#endif
#if DIRECT_COLOR
		outColor.rgb = encodeSrgb(outColor.rgb);
#endif
	}
`;

const textureDefines = ['BASE', 'METAL', 'NORMAL', 'OCCLUSION', 'EMISSIVE'] as const;

/** Builds GLSL from the same material and attribute choices used by WebGPU. */
export const webGlShaders = (
	shader: MeshShader,
	direct: boolean,
	pass: ShadowPass = ShadowPass.Off,
	features?: ViewFeatures
): { vertex: string; fragment: string } => {
	const hasAttribute = (slot: number) => Number((shader.attributes & (1 << slot)) !== 0);
	const prefix = `#version 300 es
	precision highp float;
	#define UNLIT ${Number(shader.unlit || pass === ShadowPass.Depth)}
	#define DEPTH_ONLY ${Number(pass === ShadowPass.Depth)}
	#define RECEIVE_SHADOW ${Number(pass === ShadowPass.Receive)}
	#define TRANSLATION_ONLY ${Number(!!shader.translationOnly)}
	#define ANIMATED ${Number(!!shader.animated)}
	#define INFLUENCES ${shader.influenceCount}
	#define IDENTITY_NODE ${Number(shader.identityNode)}
	#define DIRECT_COLOR ${Number(direct)}
	#define DOUBLE_SIDED ${Number(shader.doubleSided)}
	#define VARYING_WINDING ${Number(shader.varyingWinding)}
	#define ALPHA_MASK ${Number(shader.alpha === AlphaMode.Mask)}
	#define ALPHA_BLEND ${Number(shader.alpha === AlphaMode.Blend)}
	#define UV0 ${hasAttribute(MeshAttribute.Uv0)}
	#define UV1 ${hasAttribute(MeshAttribute.Uv1)}
	#define VERTEX_COLOR ${hasAttribute(MeshAttribute.Color)}
	#define TINTED ${Number(shader.tinted)}
	${glUniforms}
	`;

	let textures = '';

	for (const [slot, name] of textureDefines.entries()) {
		const mask = 1 << slot;
		const present = (shader.textures & mask) !== 0;
		textures += `\n#define ${name}_TEXTURE ${Number(present)}`;

		if (present) {
			const uv = (shader.secondaryUvs & mask) !== 0 ? 'vUv1' : 'vUv0';
			textures += `
	#define ${name}_UV ${uv}
	uniform sampler2D ${GL_TEXTURE_NAMES[slot]};
			`;
		}
	}

	return {
		vertex: prefix + glVertex,
		fragment: prefix + textures + (direct ? glSrgb : '') + glFragment(features)
	};
};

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
	${glSrgb}

	void main() {
		outColor = vec4(encodeSrgb(texture(sceneColor, uv).rgb), 1.0);
	}
`;
