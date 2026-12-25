import { describe, expect, it } from 'vitest';

import { ModelRig } from '../src/animation/model-rig';
import type { GltfDocument } from '../src/loaders/gltf/document';
import { compose, identity, MATRIX_FLOATS, transformedBounds } from '../src/matrix';
import {
	AnimationChannel,
	Interpolation,
	VERTEX_FLOATS,
	type AnimationClip,
	type AnimationTrack,
	type ModelAsset,
	type ModelPrimitive
} from '../src/model';

const track = (
	channel: AnimationChannel,
	times: number[] | Float32Array,
	values: number[],
	interpolation: Interpolation = Interpolation.Linear,
	node = 0
): AnimationTrack => ({
	node,
	channel,
	interpolation,
	times: times instanceof Float32Array ? times : Float32Array.from(times),
	values: Float32Array.from(values)
});

const clip = (...tracks: AnimationTrack[]): AnimationClip => ({
	name: 'Test',
	duration: Math.max(...tracks.map(({ times }) => times[times.length - 1])),
	tracks
});

const rigFor = (
	sources: NonNullable<GltfDocument['nodes']>,
	clips: AnimationClip[],
	extra: Partial<ModelAsset> = {}
): ModelRig => {
	const model: ModelAsset = {
		nodes: sources.map(({ children, mesh, skin, translation, rotation, scale, matrix }) => {
			const [x, y, z] = translation ?? [0, 0, 0];
			const [qx, qy, qz, qw] = rotation ?? [0, 0, 0, 1];
			const [sx, sy, sz] = scale ?? [1, 1, 1];
			const localTransform = identity();
			compose(localTransform, x, y, z, qx, qy, qz, qw, sx, sy, sz);
			if (matrix) {
				localTransform.set(matrix);
			}

			return { children: children ?? [], localTransform, mesh, skin };
		}),
		roots: [0],
		meshes: [],
		buffers: [],
		materials: [],
		materialSlots: new Uint32Array(),
		textures: [],
		skins: [],
		clips,
		bounds: { min: [0, 0, 0], max: [0, 0, 0] },
		...extra
	};

	ModelRig.prepare(model, sources);

	return ModelRig.forModel(model);
};

const vertex: ModelPrimitive = {
	vertices: {
		buffer: 0,
		byteOffset: 0,
		byteLength: VERTEX_FLOATS * Float32Array.BYTES_PER_ELEMENT
	},
	vertexCount: 1,
	materialSlot: 0,
	bounds: { min: [2, 0, 0], max: [2, 0, 0] },
	morphTargets: []
};

describe('glTF model poses', () => {
	it('shares one interval across step, linear and cubic tracks without coupling other timelines', () => {
		const times = Float32Array.of(1, 3);
		const motion = clip(
			track(AnimationChannel.Translation, times, [1, 0, 0, 4, 0, 0], Interpolation.Step),
			track(
				AnimationChannel.Translation,
				[0, 4],
				[0, 0, 0, 4, 0, 0],
				Interpolation.Linear,
				1
			),
			track(AnimationChannel.Rotation, times, [0, 0, 0, 1, 0, 0, 1, 0]),
			track(
				AnimationChannel.Scale,
				times,
				[0, 0, 0, 1, 1, 1, 4, 0, 0, -4, 0, 0, 1, 1, 1, 0, 0, 0],
				Interpolation.CubicSpline,
				1
			)
		);
		const rig = rigFor([{ children: [1] }, {}], [motion]);
		const timelines = rig.timelines(motion);

		expect(timelines).toHaveLength(2);
		expect(timelines[0].times).toBe(times);
		expect(timelines[0].tracks).toHaveLength(3);
		expect(timelines[1].tracks).toHaveLength(1);

		const pose = rig.createPose();
		const { localMatrices, nodeMatrices } = pose;

		expect(localMatrices).toHaveLength(2 * MATRIX_FLOATS);
		expect(nodeMatrices).toHaveLength(2 * MATRIX_FLOATS);

		pose.evaluate(motion, 2);
		expect(localMatrices[12]).toBe(1);
		expect(localMatrices[MATRIX_FLOATS]).toBe(3);
		expect(localMatrices[MATRIX_FLOATS + 12]).toBe(2);
		expect(nodeMatrices[MATRIX_FLOATS + 12]).toBeCloseTo(1);
		expect(nodeMatrices[MATRIX_FLOATS + 13]).toBeCloseTo(2);

		pose.evaluate(motion, 3);
		expect(nodeMatrices[12]).toBe(4);
		expect(nodeMatrices[MATRIX_FLOATS + 12]).toBeCloseTo(1);

		pose.evaluate(motion, 0.5);
		expect(nodeMatrices[MATRIX_FLOATS + 12]).toBeCloseTo(1.5);
		expect(pose.localMatrices).toBe(localMatrices);
		expect(pose.nodeMatrices).toBe(nodeMatrices);
	});

	it('keeps morph-only channels out of transform sampling and rejects foreign clips', () => {
		const weights = clip(track(AnimationChannel.Weights, [0, 1], [0, 1]));
		const other = clip(track(AnimationChannel.Translation, [0], [1, 0, 0]));
		const rig = rigFor([{ translation: [5, 0, 0] }], [weights]);
		const pose = rig.createPose();

		expect(rig.timelines(weights)).toHaveLength(0);
		pose.evaluate(weights, 0.5);
		expect(pose.nodeMatrices[12]).toBe(5);
		expect(() => pose.evaluate(other)).toThrow(/belonging to this rig/);
	});

	it('holds endpoints, takes steps on the exact key and supports backwards seeks', () => {
		const walk = clip(
			track(
				AnimationChannel.Translation,
				[1, 2, 4],
				[1, 0, 0, 3, 0, 0, 9, 0, 0],
				Interpolation.Step
			),
			track(AnimationChannel.Scale, [0, 3], [1, 1, 1, 4, 4, 4])
		);
		const pose = rigFor([{}], [walk]).createPose();
		const root = pose.nodeMatrices;

		for (const [time, x, scale] of [
			[-1, 1, 1],
			[1.5, 1, 2.5],
			[2, 3, 3],
			[4, 9, 4],
			[5, 9, 4],
			[0, 1, 1]
		]) {
			pose.evaluate(walk, time);
			expect(pose.nodeMatrices).toBe(root);
			expect([root[12], root[0]]).toEqual([x, scale]);
		}

		expect(() => pose.evaluate(walk, NaN)).toThrow(/finite/);
	});

	it('uses the shortest spherical arc and restores mirrored or collapsed axes across clips', () => {
		const rotate = clip(
			track(AnimationChannel.Rotation, [0, 1], [0, 0, 0, 1, 0, 0, -Math.sqrt(3) / 2, -0.5])
		);
		const move = clip(track(AnimationChannel.Translation, [0], [8, 0, 0]));
		const rig = rigFor([{ translation: [3, 1, 0], scale: [-2, 0, 1] }], [rotate, move]);
		const a = rig.createPose();
		const b = rig.createPose();
		const matrix = a.nodeMatrices;

		a.evaluate(rotate, 0.25);
		b.evaluate(move, 0);
		expect(matrix[0]).toBeCloseTo(-Math.sqrt(3));
		expect(matrix[1]).toBeCloseTo(-1);
		expect(matrix[5]).toBe(0);
		expect(matrix[12]).toBe(3);
		expect(b.nodeMatrices[12]).toBe(8);

		a.evaluate(move, 2);
		expect(matrix[0]).toBe(-2);
		expect(matrix[12]).toBe(8);
		a.evaluate();
		expect(matrix).toEqual(rig.model.nodes[0].localTransform);
	});

	it('normalizes cubic rotations and keeps a zero crossing finite', () => {
		const zero = [0, 0, 0, 0];
		const start = [0, 0, 0, 1];
		const spline = (w: number, z: number) =>
			clip(
				track(
					AnimationChannel.Rotation,
					[0, 2],
					[...zero, ...start, ...zero, ...zero, 0, 0, z, w, ...zero],
					Interpolation.CubicSpline
				)
			);
		const rotate = spline(0, 1);
		const cancel = spline(-1, 0);
		const pose = rigFor([{}], [rotate, cancel]).createPose();

		pose.evaluate(rotate, 1);
		expect(pose.nodeMatrices[0]).toBeCloseTo(0);
		expect(pose.nodeMatrices[1]).toBeCloseTo(1);
		pose.evaluate(cancel, 1);
		expect(pose.nodeMatrices).toEqual(identity());
	});

	it('bounds continuous cubic overshoot, changing scale and rotation between keys', () => {
		const motion = clip(
			track(
				AnimationChannel.Translation,
				[0, 2],
				[0, 0, 0, 0, 0, 0, 0, 4, 0, 0, -4, 0, 0, 0, 0, 0, 0, 0],
				Interpolation.CubicSpline
			),
			track(AnimationChannel.Scale, [0, 2], [1, 1, 1, 2, 1, 1]),
			track(AnimationChannel.Rotation, [0, 2], [0, 0, 0, 1, 0, 0, 1, 0])
		);
		const parent = identity();
		parent[13] = 3;
		const rig = rigFor([{ mesh: 0 }, { matrix: [...parent], children: [0] }], [motion], {
			roots: [1],
			meshes: [{ primitives: [vertex] }]
		});
		const bounds = rig.bounds(motion);
		const pose = rig.createPose();

		pose.evaluate(motion, 1);
		expect(pose.localMatrices[13]).toBe(2);
		expect(transformedBounds(vertex.bounds, pose.nodeMatrices).max[1]).toBeCloseTo(8);

		for (let i = 0; i <= 100; i++) {
			pose.evaluate(motion, i / 50);
			const point = transformedBounds(vertex.bounds, pose.nodeMatrices).min;
			for (let axis = 0; axis < 3; axis++) {
				expect(point[axis]).toBeGreaterThanOrEqual(bounds.min[axis]);
				expect(point[axis]).toBeLessThanOrEqual(bounds.max[axis]);
			}
		}
	});

	it('applies inverse binds in joint order and bounds the influenced vertices in model space', () => {
		const move = clip(track(AnimationChannel.Translation, [0, 1], [1, 0, 0, 5, 0, 0]));
		const inverse = identity();
		inverse[12] = -1;
		const vertices = new Float32Array(VERTEX_FLOATS);
		vertices[0] = 2;
		const skinned = {
			...vertex,
			joints: Uint16Array.of(0, 1, 0, 0),
			weights: Float32Array.of(0.75, 0.25, 0, 0)
		};
		const rig = rigFor(
			[
				{ translation: [1, 0, 0] },
				{ mesh: 0, skin: 0, translation: [100, 0, 0] },
				{ translation: [3, 0, 0], children: [0] }
			],
			[move],
			{
				roots: [1, 2],
				meshes: [{ primitives: [skinned] }],
				buffers: [new Uint8Array(vertices.buffer)],
				skins: [
					{
						joints: Uint32Array.of(0, 2),
						inverseBindMatrices: Float32Array.of(...inverse, ...identity())
					},
					{ joints: Uint32Array.of(2), inverseBindMatrices: identity() }
				]
			}
		);
		const pose = rig.createPose();
		const palette = pose.palettes[0];

		pose.evaluate();
		expect(palette[12]).toBe(3);
		pose.evaluate(move, 1);
		expect(pose.palettes[0]).toBe(palette);
		expect(palette[12]).toBe(7);
		expect(palette[MATRIX_FLOATS + 12]).toBe(3);
		expect(pose.palettes[1][12]).toBe(3);
		const bounds = rig.bounds(move);
		expect(bounds.min[0]).toBeCloseTo(5);
		expect(bounds.max[0]).toBeCloseTo(9);
	});

	it('rejects invalid hierarchies, animation targets, samplers and skins at load time', () => {
		const move = track(AnimationChannel.Translation, [0], [0, 0, 0]);
		const clips = [clip(move)];

		expect(() => rigFor([{ children: [0] }], clips)).toThrow(/Cycle/);
		expect(() => rigFor([{}, { children: [0] }, { children: [0] }], clips)).toThrow(/parent/);
		expect(() => rigFor([{ matrix: [...identity()] }], clips)).toThrow(/TRS/);
		expect(() => rigFor([], clips)).toThrow(/target/);
		expect(() => rigFor([{}], [clip(move, move)])).toThrow(/Duplicate/);
		expect(() =>
			rigFor([{}], [clip(track(AnimationChannel.Rotation, [0], [0, 0, 0, 0]))])
		).toThrow(/rotation/);
		expect(() => rigFor([{}], [clip(track(AnimationChannel.Scale, [0], [1]))])).toThrow(/size/);
		expect(() =>
			rigFor([{}], [clip(track(AnimationChannel.Translation, [1, 1], [0, 0, 0, 1, 1, 1]))])
		).toThrow(/increasing/);
		expect(() =>
			rigFor([{}], clips, {
				skins: [{ joints: Uint32Array.of(1), inverseBindMatrices: identity() }]
			})
		).toThrow(/joint node/);
	});
});
