import { AssetsPlugin } from '@dark-star/assets/ecs';
import { createWorld, read, system, write } from '@dark-star/ecs';
import { Graphics } from '@dark-star/graphics';
import { Transforms3 } from '@dark-star/transforms3';
import { describe, expect, it } from 'vitest';

import { Render, ShadowFilter, ShadowQuality, ShadowSettings3 } from '../src';

const renderWorld = () =>
	createWorld()
		.addPlugin(AssetsPlugin)
		.addPlugin(Transforms3)
		.addPlugin(Graphics)
		.addPlugin(Render());

describe('ShadowSettings3', () => {
	it('starts each world at Medium unless the builder supplies another preset', async () => {
		await using first = await renderWorld().build();
		await using second = await renderWorld()
			.registerComponent(ShadowSettings3, ShadowQuality.High)
			.build();

		await second.execute([read(ShadowSettings3)], (settings) => {
			expect(settings).toMatchObject(ShadowQuality.High);
		});
		await second.execute([write(ShadowSettings3)], (settings) => {
			settings.distance = 12.5;
		});
		await first.execute([read(ShadowSettings3)], (settings) => {
			expect(settings).toMatchObject(ShadowQuality.Medium);
		});
		expect(ShadowQuality.High.distance).toBe(150);
	});

	it('copies complete presets into the live singleton and preserves overrides when toggled', async () => {
		await using world = await renderWorld().build();

		for (const preset of Object.values(ShadowQuality)) {
			await world.execute([write(ShadowSettings3)], (settings) => {
				Object.assign(settings, preset);
			});
			await world.execute([read(ShadowSettings3)], (settings) => {
				expect(settings).toMatchObject(preset);
			});
		}

		await world.execute([write(ShadowSettings3)], (settings) => {
			Object.assign(settings, ShadowQuality.Disabled);
			settings.distance = 75.5;
			settings.filter = ShadowFilter.Hard;
		});
		await world.tick(0);
		await world.execute([write(ShadowSettings3)], (settings) => {
			expect(settings.enabled).toBe(false);
			settings.enabled = true;
		});
		await world.execute([read(ShadowSettings3)], (settings) => {
			expect(settings).toMatchObject({
				...ShadowQuality.Medium,
				distance: 75.5,
				filter: ShadowFilter.Hard
			});
		});
	});

	it('makes settings written by a system available to an ordered reader in the same tick', async () => {
		const changeQuality = system([write(ShadowSettings3)], (settings) => {
			Object.assign(settings, ShadowQuality.Ultra);
		});
		const distances: number[] = [];
		const observe = system([read(ShadowSettings3)], (settings) => {
			distances.push(settings.distance);
		}).after(changeQuality);
		await using world = await renderWorld()
			.registerSystem(changeQuality)
			.registerSystem(observe)
			.build();

		await world.tick(0);
		expect(distances).toEqual([ShadowQuality.Ultra.distance]);
	});
});
