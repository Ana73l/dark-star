import { createWorld, EntityCommands, query, read } from '@dark-star/ecs';
import { expect, it } from 'vitest';

import { Graphics, Mesh, ShadowCaster3, ShadowReceiver3 } from '../src';

it('selects casters and receivers independently for instances of the same mesh', async () => {
	await using world = await createWorld()
		.addPlugin(Graphics)
		.build();

	await world.execute([EntityCommands], (commands) => {
		commands.spawn([Mesh]);
		commands.spawn([Mesh, ShadowCaster3]);
		commands.spawn([Mesh, ShadowReceiver3]);
		commands.spawn([Mesh, ShadowCaster3, ShadowReceiver3]);
	});

	const casters = query()
		.with(Mesh, ShadowCaster3)
		.without(ShadowReceiver3)
		.select(read(Mesh));
	const receivers = query()
		.with(Mesh, ShadowReceiver3)
		.without(ShadowCaster3)
		.select(read(Mesh));
	const both = query()
		.with(Mesh, ShadowCaster3, ShadowReceiver3)
		.select(read(Mesh));
	const neither = query()
		.with(Mesh)
		.without(ShadowCaster3, ShadowReceiver3)
		.select(read(Mesh));

	await world.execute([casters, receivers, both, neither], (...selections) => {
		for (const rows of selections) {
			let total = 0;
			for (const [count] of rows) {
				total += count;
			}
			expect(total).toBe(1);
		}
	});
});
