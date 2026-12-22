import { describe, expect, it } from 'vitest';

import { EntityCommands, createWorld, query, read } from '@dark-star/ecs';
import { Position3, Transforms3 } from '@dark-star/transforms3';

import { Acceleration3, Kinematics3, Velocity3, integrateVelocity3 } from '../src';

const motion = query()
	.with(Position3, Velocity3)
	.select(read(Position3), read(Velocity3));

describe('Kinematics3', () => {
	it('applies acceleration before moving, including when velocity integration was registered first', async () => {
		await using world = await createWorld()
			.addPlugin(Transforms3)
			.registerSystem(integrateVelocity3)
			.addPlugin(Kinematics3)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position3, Velocity3, Acceleration3], (position, velocity, acceleration) => {
				position.x = 1;
				position.y = -2;
				position.z = 3;
				velocity.x = 4;
				velocity.y = -6;
				velocity.z = 8;
				acceleration.x = 2;
				acceleration.y = 4;
				acceleration.z = -6;
			});
		});

		await world.tick(0.5);
		await world.execute([motion], (rows) => {
			const [[count, positions, velocities]] = rows;
			expect(count).toBe(1);
			expect([positions.x[0], positions.y[0], positions.z[0]]).toEqual([3.5, -4, 5.5]);
			expect([velocities.x[0], velocities.y[0], velocities.z[0]]).toEqual([5, -4, 5]);
		});
	});

	it('integrates velocity with an explicitly registered position and the supplied tick deltas', async () => {
		await using world = await createWorld()
			.registerComponent(Position3)
			.addPlugin(Kinematics3)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position3, Velocity3], (_position, velocity) => {
				velocity.x = -4;
				velocity.z = 2;
			});
		});

		await world.tick(0.25);
		await world.tick();
		await world.tick(0.5);
		await world.execute([motion], (rows) => {
			const [[count, positions]] = rows;
			expect(count).toBe(1);
			expect([positions.x[0], positions.y[0], positions.z[0]]).toEqual([-3, 0, 1.5]);
		});
	});
});
