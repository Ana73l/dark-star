import { createWorld, EntityCommands, query, read } from '@dark-star/ecs';
import { describe, expect, it } from 'vitest';

import {
	AmbientHorizon3,
	AmbientLight3,
	DirectionalLight3,
	Environment3,
	EnvironmentVolume3,
	Fog3,
	FogMode,
	FogVolume3,
	Graphics,
	HeightFog3,
	HemisphereLight3,
	Light3
} from '../src';

describe('Graphics environments', () => {
	it('distinguishes ambient lights from directional lights sharing the same color schema', async () => {
		await using world = await createWorld()
			.addPlugin(Graphics)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([DirectionalLight3, Light3]);
			commands.spawn([Environment3, AmbientLight3, Light3], (environment, light) => {
				environment.priority = -2;
				environment.weight = 1;
				light.intensity = 0.25;
			});
			commands.spawn(
				[Environment3, AmbientLight3, Light3, HemisphereLight3, AmbientHorizon3],
				(environment, sky, ground, horizon) => {
					environment.weight = 0.5;
					sky.b = 1;
					ground.groundG = 0.125;
					horizon.r = 0.75;
				}
			);
		});

		const direct = query()
			.with(Light3)
			.without(AmbientLight3)
			.select(read(Light3));
		const uniform = query()
			.with(Environment3, AmbientLight3, Light3)
			.without(HemisphereLight3)
			.select(read(Environment3), read(Light3));
		const gradients = query()
			.with(Environment3, AmbientLight3, Light3, HemisphereLight3, AmbientHorizon3)
			.select(
				read(Environment3),
				read(Light3),
				read(HemisphereLight3),
				read(AmbientHorizon3)
			);

		await world.execute([direct, uniform, gradients], (sun, lights, colors) => {
			const [[count]] = sun;
			expect(count).toBe(1);
			const [[, base, light]] = lights;
			expect(base.priority).toBeInstanceOf(Int32Array);
			expect([base.priority[0], base.weight[0]]).toEqual([-2, 1]);
			expect(light.intensity[0]).toBe(0.25);
			const [[, sunset, sky, ground, horizon]] = colors;
			expect(sunset.weight[0]).toBe(0.5);
			expect([sky.b[0], ground.groundG[0], horizon.r[0]]).toEqual([1, 0.125, 0.75]);
		});
	});

	it('keeps regional fog and height settings separate from bounded mist', async () => {
		await using world = await createWorld()
			.addPlugin(Graphics)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn(
				[Environment3, EnvironmentVolume3, Fog3, HeightFog3],
				(environment, region, fog, height) => {
					environment.weight = 1;
					region.blendDistance = 5;
					fog.mode = FogMode.ExponentialSquared;
					fog.start = 2;
					fog.density = 0.125;
					height.baseHeight = -10;
					height.falloff = 0.25;
				}
			);
			commands.spawn([FogVolume3], (mist) => {
				mist.r = 0.5;
				mist.g = 0.75;
				mist.b = 1;
				mist.density = 0.0625;
			});
		});

		const regions = query()
			.with(EnvironmentVolume3, Fog3, HeightFog3)
			.select(read(EnvironmentVolume3), read(Fog3), read(HeightFog3));
		const patches = query()
			.with(FogVolume3)
			.without(Environment3, Fog3)
			.select(read(FogVolume3));

		await world.execute([regions, patches], (regionRows, patchRows) => {
			const [[, region, fog, height]] = regionRows;
			expect(region.blendDistance[0]).toBe(5);
			expect(fog.mode).toBeInstanceOf(Uint8Array);
			expect(fog.mode[0]).toBe(FogMode.ExponentialSquared);
			expect([fog.start[0], fog.density[0]]).toEqual([2, 0.125]);
			expect([height.baseHeight[0], height.falloff[0]]).toEqual([-10, 0.25]);

			const [[, mist]] = patchRows;
			expect(mist.density).toBeInstanceOf(Float32Array);
			expect([mist.r[0], mist.g[0], mist.b[0], mist.density[0]]).toEqual([
				0.5, 0.75, 1, 0.0625
			]);
		});
	});
});
