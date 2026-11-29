import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sceneSize, seedPairSource } from '../spatial-pairs.mjs';
import { seedVelocity } from '../spatial.mjs';

const fixture = (spec) => {
	const count = spec.entityCount;
	const side = sceneSize(spec);
	const source = Object.fromEntries(['x', 'y', 'z', 'extent', 'box'].map((axis) => [axis, new Float32Array(count)]));
	seedPairSource(source, spec, side);
	const bytes = Buffer.allocUnsafe(16 + count * 32);
	bytes.writeDoubleLE(side, 0);
	bytes.writeDoubleLE(spec.payload === 'combat' ? 0.095 : 0.055, 8);
	let offset = 16;
	for (let slot = 0; slot < count; slot++) {
		offset = bytes.writeFloatLE(source.x[slot], offset);
		offset = bytes.writeFloatLE(source.y[slot], offset);
		offset = bytes.writeFloatLE(source.z[slot], offset);
		offset = bytes.writeFloatLE(source.extent[slot], offset);
		offset = bytes.writeFloatLE(seedVelocity(slot, 0x243f6a89), offset);
		offset = bytes.writeFloatLE(seedVelocity(slot, 0x9e3779b1), offset);
		offset = bytes.writeFloatLE(seedVelocity(slot, 0xb5297a4d), offset);
		offset = bytes.writeFloatLE(source.box[slot], offset);
	}
	return bytes;
};

export function* runNativeRapier(executable, spec, { warmup, samples, workers }) {
	const dir = mkdtempSync(join(tmpdir(), 'dark-star-native-rapier-'));
	const path = join(dir, 'scene.bin');
	try {
		writeFileSync(path, fixture(spec));
		// Dark Star's calling thread also takes jobs from the queue.
		for (const threads of [1, ...workers.map((count) => count + 1)]) {
			const output = execFileSync(executable, [path, String(warmup), String(samples), String(threads)], { encoding: 'utf8' });
			yield { ...JSON.parse(output), scene: spec.payload, bodies: spec.entityCount, engine: 'Rapier native' };
		}
	} finally {
		rmSync(path, { force: true });
		rmdirSync(dir);
	}
}
