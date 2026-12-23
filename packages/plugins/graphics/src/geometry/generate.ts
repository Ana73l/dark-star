import { assert } from '@dark-star/ecs';

import { GeometryKind, type GeometryData, type GeometrySource } from './geometry';
import type { Vector3 } from './transform';

/**
 * @internal
 *
 * Radians in a complete ring around the local Y axis.
 */
const FULL_TURN = Math.PI * 2;

/**
 * @internal
 *
 * Upper bound for vertex and index counts checked before buffer allocation.
 */
const UINT32_MAX = 0xffff_ffff;

/**
 * @internal
 *
 * A zero-based 16-bit index can address vertices 0 through 65,535 inclusive.
 */
export const UINT16_VERTEX_CAPACITY = 0x1_0000;

/**
 * @internal
 *
 * Number of vertex references in a triangle, whether indexed or sequential.
 */
export const TRIANGLE_SIZE = 3;

/** @internal Number of floats per vertex in each tightly packed attribute buffer. */
export const POSITION_SIZE = 3;
export const NORMAL_SIZE = 3;
export const UV_SIZE = 2;

const VERTICES_PER_QUAD = 4;
const TRIANGLES_PER_QUAD = 2;
const BOX_FACE_COUNT = 6;
const WALL_RING_COUNT = 2;

/**
 * @internal
 *
 * Writes indexed triangles directly into the attribute buffers of one primitive.
 *
 * @remarks
 * Each generator determines its final topology before allocating the arrays.
 * Vertex and index cursors advance independently so adjacent faces can share
 * vertices without creating temporary objects or growing arrays.
 */
class Triangles implements GeometryData {
	/**
	 * Local XYZ coordinates in insertion order.
	 */
	public readonly positions: Float32Array;

	/**
	 * Unit XYZ surface directions aligned with the position buffer.
	 */
	public readonly normals: Float32Array;

	/**
	 * UV pairs including any duplicate vertices needed at a texture seam.
	 */
	public readonly uvs: Float32Array;

	/**
	 * Three zero-based vertex indices per front-facing triangle.
	 */
	public readonly indices: Uint16Array | Uint32Array;

	/**
	 * @private
	 *
	 * Number of vertices already written and index of the next vertex.
	 */
	#count = 0;

	/**
	 * @private
	 *
	 * Offset of the next triangle in the index buffer, measured in indices.
	 */
	#cursor = 0;

	/**
	 * Allocates the final buffers for a primitive. With zero-based indices,
	 * 65,536 vertices still fit in a 16-bit index buffer.
	 *
	 * @param vertices - Total vertex count including seams and hard edges.
	 * @param triangles - Number of nondegenerate triangles to emit.
	 * @throws If the requested counts exceed the supported buffer sizes.
	 */
	public constructor(vertices: number, triangles: number) {
		const indexCount = triangles * TRIANGLE_SIZE;

		assert(vertices <= UINT32_MAX && indexCount <= UINT32_MAX, 'Too many geometry segments');

		this.positions = new Float32Array(vertices * POSITION_SIZE);
		this.normals = new Float32Array(vertices * NORMAL_SIZE);
		this.uvs = new Float32Array(vertices * UV_SIZE);
		this.indices =
			vertices <= UINT16_VERTEX_CAPACITY
				? new Uint16Array(indexCount)
				: new Uint32Array(indexCount);
	}

	/**
	 * Writes one vertex into all three attribute buffers at the same logical index.
	 *
	 * @param x - Position along X.
	 * @param y - Position along Y.
	 * @param z - Position along Z.
	 * @param nx - X component of the unit normal.
	 * @param ny - Y component of the unit normal.
	 * @param nz - Z component of the unit normal.
	 * @param u - Horizontal texture coordinate.
	 * @param v - Vertical texture coordinate.
	 */
	public vertex(
		x: number,
		y: number,
		z: number,
		nx: number,
		ny: number,
		nz: number,
		u: number,
		v: number
	): void {
		const i = this.#count++;
		const position = POSITION_SIZE * i;
		const normal = NORMAL_SIZE * i;
		const uv = UV_SIZE * i;

		this.positions[position] = x;
		this.positions[position + 1] = y;
		this.positions[position + 2] = z;

		this.normals[normal] = nx;
		this.normals[normal + 1] = ny;
		this.normals[normal + 2] = nz;

		this.uvs[uv] = u;
		this.uvs[uv + 1] = v;
	}

	/**
	 * Appends a triangle with counterclockwise winding when viewed from the front.
	 *
	 * @param a - First vertex index.
	 * @param b - Second vertex index.
	 * @param c - Third vertex index.
	 */
	public triangle(a: number, b: number, c: number): void {
		this.indices[this.#cursor++] = a;
		this.indices[this.#cursor++] = b;
		this.indices[this.#cursor++] = c;
	}

	/**
	 * Writes four corners and two triangles for a flat rectangular face.
	 *
	 * @param center - Midpoint of the face in local coordinates.
	 * @param across - Full vector from the left edge to the right edge.
	 * @param up - Full vector from the bottom edge to the top edge.
	 * @param normal - Outward unit vector shared by the four corners.
	 */
	public face(center: Vector3, across: Vector3, up: Vector3, normal: Vector3): void {
		const start = this.#count;

		for (let i = 0; i < VERTICES_PER_QUAD; i++) {
			const u = i & 1;
			const v = i >> 1;

			this.vertex(
				center[0] + (u - 0.5) * across[0] + (v - 0.5) * up[0],
				center[1] + (u - 0.5) * across[1] + (v - 0.5) * up[1],
				center[2] + (u - 0.5) * across[2] + (v - 0.5) * up[2],
				normal[0],
				normal[1],
				normal[2],
				u,
				1 - v
			);
		}

		this.triangle(start, start + 1, start + 2);
		this.triangle(start + 1, start + 3, start + 2);
	}

	/**
	 * Joins the two most recent rings. Each segment normally produces two triangles.
	 * At a pole, one edge collapses to a point and only one triangle has area.
	 *
	 * @param segments - Number of segments in each ring, excluding the duplicate seam vertex.
	 * @param bottomPole - Whether the first ring collapses to a point.
	 * @param topPole - Whether the second ring collapses to a point.
	 */
	public band(segments: number, bottomPole: boolean, topPole: boolean): void {
		const width = segments + 1;
		const start = this.#count - 2 * width;

		for (let i = start; i < start + segments; i++) {
			if (!bottomPole) {
				this.triangle(i, i + width, i + 1);
			}

			if (!topPole) {
				this.triangle(i + 1, i + width, i + width + 1);
			}
		}
	}

	/**
	 * Writes a horizontal ring with normals derived from its circular profile.
	 * The seam uses angle zero twice so the first and last vertices coincide exactly
	 * even though their U coordinates differ.
	 *
	 * @param segments - Number of equal divisions around Y.
	 * @param radius - Horizontal distance from the Y axis, or zero at a pole.
	 * @param y - Height of the ring.
	 * @param radial - Signed horizontal component of the surface normal.
	 * @param ny - Vertical component of the surface normal.
	 * @param v - Vertical texture coordinate shared by the ring.
	 */
	public ring(
		segments: number,
		radius: number,
		y: number,
		radial: number,
		ny: number,
		v: number
	): void {
		for (let i = 0; i <= segments; i++) {
			const u = i / segments;
			const angle = i === segments ? 0 : FULL_TURN * u;
			const x = Math.cos(angle);
			const z = Math.sin(angle);

			this.vertex(radius * x, y, radius * z, radial * x, ny, radial * z, u, v);
		}
	}

	/**
	 * Closes one end with a triangle fan. Separate rim vertices allow the cap
	 * to have a flat normal independent of the side wall.
	 *
	 * @param segments - Number of triangles in the fan.
	 * @param radius - Distance from the center to the rim.
	 * @param y - Position of the cap along the Y axis.
	 * @param direction - Positive one for a top cap or negative one for a bottom cap.
	 */
	public cap(segments: number, radius: number, y: number, direction: number): void {
		const center = this.#count;

		this.vertex(0, y, 0, 0, direction, 0, 0.5, 0.5);

		for (let i = 0; i < segments; i++) {
			const x = Math.cos((FULL_TURN * i) / segments);
			const z = Math.sin((FULL_TURN * i) / segments);

			this.vertex(
				radius * x,
				y,
				radius * z,
				0,
				direction,
				0,
				(1 + x) / 2,
				(1 + direction * z) / 2
			);

			const a = center + 1 + i;
			const b = i === segments - 1 ? center + 1 : a + 1;

			if (direction > 0) {
				this.triangle(center, b, a);
			} else {
				this.triangle(center, a, b);
			}
		}
	}
}

/**
 * @internal
 *
 * Generates a sphere or capsule from successive latitude rings.
 * A capsule uses two equatorial rings separated by its straight section.
 * The V coordinate follows the distance along the profile through both caps.
 *
 * @param radius - Radius of the spherical surface.
 * @param segments - Subdivisions around each ring.
 * @param rings - Bands across a sphere or across each hemisphere of a capsule.
 * @param height - Length of the straight section, or zero for a sphere.
 * @returns A smooth surface closed with a triangle fan at each pole.
 */
const rounded = (radius: number, segments: number, rings: number, height: number): GeometryData => {
	const capsule = height > 0;
	const bands = capsule ? 2 * rings + 1 : rings;
	const data = new Triangles(
		(segments + 1) * (bands + 1),
		TRIANGLES_PER_QUAD * segments * (bands - 1)
	);
	const circumference = Math.PI * radius + height;

	for (let row = 0; row <= bands; row++) {
		const top = capsule && row > rings;
		const t = capsule ? (row - Number(top)) / (2 * rings) : row / rings;
		const angle = Math.PI * (t - 0.5);
		const radial = row === 0 || row === bands ? 0 : Math.cos(angle);
		const ny = Math.sin(angle);
		const y = ny * radius + (top ? height / 2 : -height / 2);
		const v = (t * Math.PI * radius + (top ? height : 0)) / circumference;

		data.ring(segments, radius * radial, y, radial, ny, 1 - v);

		if (row > 0) {
			data.band(segments, row === 1, row === bands);
		}
	}

	return data;
};

/**
 * @internal
 *
 * Generates the side wall and flat ends of a cylinder or cone.
 * The cone's upper ring collapses to a tip and its side normals account
 * for the slope from the base to the tip.
 *
 * @param radius - Radius of the lower ring.
 * @param segments - Subdivisions around the wall and each cap.
 * @param height - Distance between the bottom and top rings.
 * @param cone - Whether the upper ring forms a point.
 * @returns Indexed geometry with independent wall and cap vertices.
 */
const capped = (radius: number, segments: number, height: number, cone: boolean): GeometryData => {
	const caps = cone ? 1 : 2;
	const wallTriangles = cone ? 1 : TRIANGLES_PER_QUAD;
	const data = new Triangles(
		(WALL_RING_COUNT + caps) * (segments + 1),
		(wallTriangles + caps) * segments
	);
	const length = cone ? Math.hypot(radius, height) : height;
	const radial = height / length;
	const ny = cone ? radius / length : 0;

	data.ring(segments, radius, -height / 2, radial, ny, 1);
	data.ring(segments, cone ? 0 : radius, height / 2, radial, ny, 0);
	data.band(segments, false, cone);
	data.cap(segments, radius, -height / 2, -1);

	if (!cone) {
		data.cap(segments, radius, height / 2, 1);
	}

	return data;
};

/**
 * @internal
 *
 * Resolves an untransformed shape into triangle data. Custom shapes reuse
 * their supplied buffers. Generated shapes include normals and a primary UV set.
 *
 * @param source - Validated custom vertex data or primitive dimensions.
 * @returns Local triangle data ready for bounds calculation.
 */
export const generate = (
	source: Exclude<GeometrySource, { kind: typeof GeometryKind.Transform }>
): GeometryData => {
	switch (source.kind) {
		case GeometryKind.Custom:
			return source.vertices;

		case GeometryKind.Box: {
			const { width: w, height: h, depth: d } = source;
			const data = new Triangles(
				BOX_FACE_COUNT * VERTICES_PER_QUAD,
				BOX_FACE_COUNT * TRIANGLES_PER_QUAD
			);

			data.face([0, 0, d / 2], [w, 0, 0], [0, h, 0], [0, 0, 1]);
			data.face([0, 0, -d / 2], [-w, 0, 0], [0, h, 0], [0, 0, -1]);
			data.face([w / 2, 0, 0], [0, 0, -d], [0, h, 0], [1, 0, 0]);
			data.face([-w / 2, 0, 0], [0, 0, d], [0, h, 0], [-1, 0, 0]);
			data.face([0, h / 2, 0], [w, 0, 0], [0, 0, -d], [0, 1, 0]);
			data.face([0, -h / 2, 0], [w, 0, 0], [0, 0, d], [0, -1, 0]);

			return data;
		}

		case GeometryKind.Plane: {
			const data = new Triangles(VERTICES_PER_QUAD, TRIANGLES_PER_QUAD);

			data.face([0, 0, 0], [source.width, 0, 0], [0, 0, -source.depth], [0, 1, 0]);

			return data;
		}

		case GeometryKind.Quad: {
			const data = new Triangles(VERTICES_PER_QUAD, TRIANGLES_PER_QUAD);

			data.face([0, 0, 0], [source.width, 0, 0], [0, source.height, 0], [0, 0, 1]);

			return data;
		}

		case GeometryKind.Sphere:
			return rounded(source.radius, source.segments, source.rings, 0);

		case GeometryKind.Capsule:
			return rounded(source.radius, source.segments, source.rings, source.height);

		case GeometryKind.Cylinder:
		case GeometryKind.Cone:
			return capped(
				source.radius,
				source.segments,
				source.height,
				source.kind === GeometryKind.Cone
			);

		case GeometryKind.Torus: {
			const { segments, tubeSegments, radius, tubeRadius } = source;
			const data = new Triangles(
				(segments + 1) * (tubeSegments + 1),
				TRIANGLES_PER_QUAD * segments * tubeSegments
			);

			for (let row = 0; row <= tubeSegments; row++) {
				const angle = row === tubeSegments ? 0 : (FULL_TURN * row) / tubeSegments;
				const radial = Math.cos(angle);
				const ny = Math.sin(angle);

				data.ring(
					segments,
					radius + tubeRadius * radial,
					tubeRadius * ny,
					radial,
					ny,
					1 - row / tubeSegments
				);

				if (row > 0) {
					data.band(segments, false, false);
				}
			}

			return data;
		}
	}
};
