# Queries and access

Queries combine component filters with typed selection.

- `query().with(A).withAny(B).without(C)` defines inclusion/exclusion filters.
- `select(...)` defines the column layout and access (read/write).
- `QueryResult` exposes `each()` and `[Symbol.iterator]()` helpers.

Every entity has an ID. Select `Entity` or `read(Entity)` to include the read-only ID column.
For example, `query().with(Position).select(Entity, read(Position))` yields batches of IDs and positions.

## Select from an archetype

An `archetype()` from `@dark-star/ecs` can also create a query selector. `Projectile.select(...)` uses the same filter as `query().with(...Projectile.components).select(...)`. It matches every table that has all of the archetype's components, including shapes declared with `.extend()` and tables that gained additional components later.

```ts
const Projectile = archetype(Position, Velocity, ProjectileTag);
const position = Projectile.select(Entity, read(Position));

const move = Projectile.select(write(Position), read(Velocity)).system((projectiles) => {
	for (const [count, position, velocity] of projectiles) {
		for (let row = 0; row < count; row++) {
			position.x[row] += velocity.x[row];
		}
	}
});

const inspect = system([position], (projectiles) => {
	// Read projectile IDs and positions.
});
```

## Access rules

- `read(component)` marks read access.
- `write(component)` marks write access.
- Other unwrapped components default to write access.

Access declarations power conflict detection and parallel scheduling.
