import { describe, expect, it } from 'vitest';

import { EntityCommands, createWorld, query, read } from '@dark-star/ecs';
import { Acceleration2, Kinematics2, Velocity2, integrateVelocity2 } from '@dark-star/kinematics2';
import { Position2, Transforms2 } from '@dark-star/transforms2';

const motion = query()
	.with(Position2, Velocity2)
	.select(read(Position2), read(Velocity2));

describe('Kinematics2', () => {
	it('uses updated velocity for movement even when integration is registered first', async () => {
		await using world = await createWorld()
			.addPlugin(Transforms2)
			.registerSystem(integrateVelocity2)
			.addPlugin(Kinematics2)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position2, Velocity2, Acceleration2], (position, velocity, acceleration) => {
				position.x = 1;
				position.y = -2;
				velocity.x = 4;
				velocity.y = -6;
				acceleration.x = 2;
				acceleration.y = 4;
			});
		});

		await world.tick(0.5);
		await world.execute([motion], (rows) => {
			const [[count, positions, velocities]] = rows;
			expect(count).toBe(1);
			expect([positions.x[0], positions.y[0]]).toEqual([3.5, -4]);
			expect([velocities.x[0], velocities.y[0]]).toEqual([5, -4]);
		});
	});

	it('integrates velocity without acceleration and uses the delta of each tick', async () => {
		await using world = await createWorld()
			.registerComponent(Position2)
			.addPlugin(Kinematics2)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Position2, Velocity2], (_position, velocity) => {
				velocity.x = -4;
				velocity.y = 2;
			});
		});
		await world.tick(0.25);
		await world.tick();
		await world.tick(0.5);

		await world.execute([motion], (rows) => {
			const [[count, positions, velocities]] = rows;
			expect(count).toBe(1);
			expect([positions.x[0], positions.y[0]]).toEqual([-3, 1.5]);
			expect([velocities.x[0], velocities.y[0]]).toEqual([-4, 2]);
		});
	});

	it('applies persistent acceleration even when the entity has no position', async () => {
		await using world = await createWorld()
			.addPlugin(Transforms2)
			.addPlugin(Kinematics2)
			.build();

		await world.execute([EntityCommands], (commands) => {
			commands.spawn([Velocity2, Acceleration2], (_velocity, acceleration) => {
				acceleration.x = 4;
				acceleration.y = -2;
			});
		});
		await world.tick(0.25);
		await world.tick(0.5);

		const velocities = query()
			.with(Velocity2, Acceleration2)
			.select(read(Velocity2), read(Acceleration2));
		await world.execute([velocities], (rows) => {
			const [[count, velocity, acceleration]] = rows;
			expect(count).toBe(1);
			expect([velocity.x[0], velocity.y[0]]).toEqual([3, -1.5]);
			expect([acceleration.x[0], acceleration.y[0]]).toEqual([4, -2]);
		});
	});
});
