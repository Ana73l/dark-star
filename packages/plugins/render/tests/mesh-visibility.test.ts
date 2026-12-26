import { describe, expect, it } from 'vitest';

import { compose, identity } from '../src/matrix';
import { ZERO_SCALE_FALLBACK } from '../src/scene/instance-attributes';
import { boxSupport, meshInFrustum } from '../src/scene/mesh-visibility';

describe('oriented mesh bounds', () => {
	it('matches the eight transformed corners for an asymmetric box with signed scales', () => {
		const box = { min: [-1, 2, -3], max: [4, 8, 2] } as const;
		const rotation = {
			x: Float32Array.of(0, 0.1),
			y: Float32Array.of(0, -0.5),
			z: Float32Array.of(0, 0.3),
			w: Float32Array.of(1, Math.sqrt(0.65))
		};
		const scale = {
			x: Float32Array.of(0, -2),
			y: Float32Array.of(1, 0.5),
			z: Float32Array.of(-1, 3)
		};
		const matrix = identity();
		for (const row of [0, 1]) {
			compose(
				matrix, 0, 0, 0,
				rotation.x[row], rotation.y[row], rotation.z[row], rotation.w[row],
				scale.x[row] || ZERO_SCALE_FALLBACK, scale.y[row], scale.z[row]
			);
			for (const [nx, ny, nz] of [[1, 0, 0], [0, -1, 0], [0, 0, 1], [-0.6, 0.8, 0]]) {
				let farthest = -Infinity;
				for (const x of [box.min[0], box.max[0]]) {
					for (const y of [box.min[1], box.max[1]]) {
						for (const z of [box.min[2], box.max[2]]) {
							const px = matrix[0] * x + matrix[4] * y + matrix[8] * z;
							const py = matrix[1] * x + matrix[5] * y + matrix[9] * z;
							const pz = matrix[2] * x + matrix[6] * y + matrix[10] * z;
							farthest = Math.max(farthest, nx * px + ny * py + nz * pz);
						}
					}
				}
				expect(boxSupport(box, rotation, scale, row, nx, ny, nz)).toBeCloseTo(farthest, 5);
			}
		}
	});

	it('keeps tangencies and tests only the planes left by page culling', () => {
		const planes = Float32Array.of(1, 0, 0, 1, -1, 0, 0, 1);
		const box = { min: [-0.125, 0, 0], max: [0.125, 4, 0] } as const;
		const visible = (x: number, mask: number) =>
			meshInFrustum(planes, mask, x, 0, 0, 4.1, box, undefined, undefined, 0);

		expect(visible(1.125, 3)).toBe(true);
		expect(visible(-1.125, 3)).toBe(true);
		expect(visible(1.126, 3)).toBe(false);
		expect(visible(-1.126, 3)).toBe(false);
		expect(visible(1.126, 1)).toBe(true);
		expect(visible(-1.126, 2)).toBe(true);
	});
});
