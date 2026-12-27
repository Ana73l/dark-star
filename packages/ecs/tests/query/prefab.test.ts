import { describe, expect, it } from 'vitest';
import { Prefab as BasePrefab } from '@dark-star/entities';
import { Prefab, Entity, QuerySelector, prefab, component, createWorld, f32, read, system, tag, write } from '@dark-star/ecs';

describe('Prefab selectors', () => {
	it('matches the base shape and all tables with extra components', async () => {
		const Position = component({ x: f32 });
		const ProjectileTag = tag();
		const Effect = tag();
		const Damage = component({ amount: f32 });
		const Projectile = prefab().with(Position).with(ProjectileTag);
		const Bullet = Projectile.with(Damage);

		expect(Bullet).toBeInstanceOf(Prefab);
		expect(Bullet).toBeInstanceOf(BasePrefab);
		expect(Bullet.with).toBe(Projectile.with);
		expect(Bullet.select).toBe(Projectile.select);

		const projectiles = Projectile.select(write(Position));
		const bullets = Bullet.select(Entity, read(Damage));
		expect(projectiles).toBeInstanceOf(QuerySelector);

		const damages = new Map<bigint, number>();
		const move = projectiles.system((result) => {
			for (const [count, position] of result) {
				for (let row = 0; row < count; row++) {
					position.x[row]++;
				}
			}
		});
		const inspect = system([bullets], (result) => {
			result.each((entity, damage) => damages.set(entity.id, damage.amount));
		}).after(move);

		const world = await createWorld()
			.registerComponent(Position)
			.registerComponent(ProjectileTag)
			.registerComponent(Damage)
			.registerComponent(Effect)
			.registerSystem(move)
			.registerSystem(inspect)
			.build();

		try {
			const { registry } = world;
			const projectile = registry.createEntity(Projectile);
			const bullet = registry.createEntity(Bullet, [Position, Damage], (position, damage) => {
				position.x = 10;
				damage.amount = 2;
			});
			const enhanced = registry.createEntity([Effect, Damage, ProjectileTag, Position]);
			registry.setComponent(enhanced, Damage, { amount: 3 });
			const unrelated = registry.createEntity([Position, Damage]);

			await world.tick(1);

			expect(registry.getComponent(projectile, Position)?.x).toBe(1);
			expect(registry.getComponent(bullet, Position)?.x).toBe(11);
			expect(registry.getComponent(enhanced, Position)?.x).toBe(1);
			expect(registry.getComponent(unrelated, Position)?.x).toBe(0);
			expect(damages).toEqual(new Map([[bullet, 2], [enhanced, 3]]));
		} finally {
			await world.dispose();
		}
	});
});
