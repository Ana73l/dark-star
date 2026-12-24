import { AlphaMode } from '../../model';
import { MAX_FOG_LAYERS, MAX_FOG_VOLUMES } from '../frame';
import { MeshAttribute, type MeshShader } from '../mesh-layout';
import { environmentShader } from './environment';

const glUniforms = `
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

export const GL_TEXTURE_NAMES = [
	'baseMap',
	'metalMap',
	'normalMap',
	'occlusionMap',
	'emissiveMap'
] as const;

const glVertex = `
	layout(location=0) in vec3 position;
	out vec3 vWorld;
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
#if IDENTITY_NODE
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
#if !UNLIT
#if IDENTITY_NODE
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
		vWinding = emission.w * scale.x * scale.y * scale.z;
#endif
	}
`;

const glSrgb = `
	vec3 encodeSrgb(vec3 color) {
		vec3 c = clamp(color, 0.0, 1.0);
		return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
			step(vec3(0.0031308), c));
	}
`;

const glFragment = `
	${environmentShader}
	in vec3 vWorld;
#if !UNLIT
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
#if NORMAL_TEXTURE
		vec2 coords = NORMAL_UV;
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
		vec3 v = normalize(eye.xyz - vWorld);
		vec3 h = normalize(v + light.xyz);
		float nl = max(dot(n, light.xyz), 0.0);
		float nv = max(dot(n, v), 0.001);
		float nh = max(dot(n, h), 0.0);
		float vh = max(dot(v, h), 0.0);
		float a2 = roughness * roughness * roughness * roughness;
		float d = nh * nh * (a2 - 1.0) + 1.0;
		float distribution = a2 / (3.141593 * d * d);
		float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
		float g = (nl / max(nl * (1.0 - k) + k, 0.001)) * (nv / max(nv * (1.0 - k) + k, 0.001));
		vec3 f0 = mix(vec3(0.04), color.rgb, metallic);
		vec3 f = f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
		vec3 diffuse = (1.0 - f) * (1.0 - metallic) * color.rgb / 3.141593;
		vec3 direct = (diffuse + distribution * g * f / max(4.0 * nv * nl, 0.001)) * radiance.rgb * nl;
		outColor = vec4(direct + color.rgb * ambientLight(n) * occlusion + emitted, alpha);
#endif
		outColor.rgb = applyFog(outColor.rgb, vWorld);
#if DIRECT_COLOR
		outColor.rgb = encodeSrgb(outColor.rgb);
#endif
	}
`;

const textureDefines = ['BASE', 'METAL', 'NORMAL', 'OCCLUSION', 'EMISSIVE'] as const;

/** Builds GLSL from the same material and attribute choices used by WebGPU. */
export const webGlShaders = (
	shader: MeshShader,
	direct: boolean
): { vertex: string; fragment: string } => {
	const hasAttribute = (slot: number) => Number((shader.attributes & (1 << slot)) !== 0);
	const prefix = `#version 300 es
	precision highp float;
	#define UNLIT ${Number(shader.unlit)}
	#define TRANSLATION_ONLY ${Number(!!shader.translationOnly)}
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
		fragment: prefix + textures + (direct ? glSrgb : '') + glFragment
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
