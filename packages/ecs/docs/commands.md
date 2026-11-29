# Commands and structural changes

`EntityCommands` queues `spawn`, `destroy`, `attach`, and `detach` on the thread running the system. The main thread applies queued commands at the same points in both built-in executors.

- Before a tick, pending main-thread commands apply before any system runs.
- At tick end, remaining commands apply before `world.tick()` resolves. A multithreaded world collects the worker command buffers and publishes any new storage metadata to the workers.
- During a tick, order an explicit commit between a producer and a consumer when the consumer needs to query the resulting entities. `.before()` and `.after()` order the systems by themselves.

```ts
const commitCommands = system([World], async (world) => {
	await world.sync.commit();
}).after(spawnProjectiles).before(updateProjectiles);
```

Register `commitCommands` alongside both systems. A commit applies the queued commands from all threads. Use an explicit commit between producers if their commands must apply in a particular order across threads.

Direct writes to existing component data become visible to ordered systems when the writer finishes. In multithreaded worlds, stage boundaries also publish events and resource deltas from main and workers. Those publications leave deferred commands queued.

## Initialized spawns

Use a component list for a one-off shape or `archetype()` for a shape you create repeatedly. Extend a descriptor with `.extend(...components)` to declare a related shape.

```ts
const Projectile = archetype(Position, Velocity, ProjectileTag);
const Bullet = Projectile.extend(Damage);

const id = commands.spawn(Bullet, (position, velocity, damage) => {
	position.x = 20;
	velocity.x = 5;
	damage.amount = 10;
});

commands.spawn(100, [Position, Velocity], (position, velocity, index) => {
	position.x = index;
	velocity.x = 5;
});
```

The initializer runs synchronously where the command is issued. Its writable views follow the declared component order, skipping tags and the built-in entity component. Use the views only during that call and queue further edits after it returns. Bulk spawns pass the zero-based index last. Completed rows stay queued if a later initializer throws.

Single spawns return a temporary ID that can be passed to other commands in the same buffer. Bulk spawns return `void`. The initializer is optional when the default component values suffice.

The same component lists, archetypes, and initializers work with `world.registry.createEntity` for immediate spawning on the main thread. A single immediate creation returns the live entity ID.
