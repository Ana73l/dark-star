# Worlds and builders

Worlds are created through builders to keep configuration explicit and deterministic.

- Use `createWorld()` in a shared bootstrap module. Export the configured builder as the default and pass that module's URL to `useThreads(count, import.meta.url)`. Call `.build()` on main. Each worker imports the same builder and builds its replica.
- Main and workers register components, systems, events, and resources in the same order. Workers initialize their shared resources and apply any initial changes before resolving system parameters.
- `useThreads(count, bootstrapPath)` enables ECS workers and allocates registry and event storage with `SharedArrayBuffer` when shared memory is available.
- Single-threaded worlds use `ArrayBuffer`. A request for ECS workers falls back to one thread when shared memory is unavailable.

The built world exposes `registry`, `queries`, `events`, `commands`, `threads`, `systems`, `sync`, and `resources`.

## Tick lifecycle

Call `world.tick(deltaTime)` to advance the world. Calls made during an active tick return the same promise. The first call supplies the delta time for that tick. Call `tick()` again after it settles to advance the simulation.

If a tick fails, its callers receive the same rejection. The world rejects further ticks and command commits. Dispose it and build a new world to continue.

Await `world.tick()` and `world.dispose()` from the code that drives the world. Disposal blocks new work, waits for accepted ticks and operations and any in-flight commit, then disposes resources and workers. Repeated disposal calls return the same promise.

`world.systems` exposes `enable()`, `disable()`, `pause()`, and `resume()`. The world calls the configured executor's `run()` and manages its lifecycle, including for custom executors.

## One-off callbacks

`builder.onStartup(dependencies, callback)` runs once per main-world build. Startup callbacks run in registration order after singleton and resource initialization. Each callback's deferred entity commands are applied before the next callback. The initial worker snapshot includes the resulting state.

`world.execute(dependencies, callback)` runs on main at idle or after the active tick commits. Accepted operations and ticks execute serially. It returns a promise for the callback's result, after deferred commands and worker publication complete. The world stays at that boundary while an async callback runs. A callback failure rejects the operation and publishes changes already made. Await `execute()` from outside callbacks and systems that currently own the world boundary.

`world.onDispose(dependencies, callback)` registers shutdown work and returns a function that unregisters it. Hooks can read the world and its resources after active work finishes, before those services are released. Subsequent hooks and service cleanup continue if a hook fails.

All three resolve system parameters when the callback runs. For a partitioned resource, inject the parent descriptor and select the region inside the callback. Systems receive their partition from the executor.

```ts
const world = await createWorld()
	.registerComponent(Position)
	.onStartup([EntityCommands], (commands) => {
		commands.spawn([Position]);
	})
	.build();

const count = await world.execute([query().with(Position).select(Entity)], (rows) => {
	let total = 0;
	for (const [size] of rows) {
		total += size;
	}
	return total;
});

world.onDispose([], () => renderer.dispose());
```

## Resources

Use `resource(create, options?)` or `resource(dependencies, create, options?)`. Register the returned `ResourceDescriptor` with `registerResource()` and pass it to systems with `read()` or `write()`.

```ts
const Config = singleton({ cellSize: f32 });

const GridSettings = resource(
	[read(Config)],
	(config) => ({ cellSize: config.cellSize }),
	{ mainThreadOnly: false },
);

const builder = createWorld()
	.useThreads(4, import.meta.url)
	.registerComponent(Config, { cellSize: 16 })
	.registerResource(GridSettings);

export default builder;
```

Resources default to main-thread-only. Set `mainThreadOnly: false` to create an instance in each ECS worker as well. Those factories require worker-resolvable dependencies. `world.resources.get(descriptor)` retrieves the local instance.

On main, `build()` registers components and attaches configured singleton values before calling every resource factory in dependency order. Each resolved dependency is passed as a positional argument in the order declared. After every main-world instance exists, the world calls any synchronous `init()` hooks in dependency order. A factory can retain a dependency and then read its initialized state in `init()`.

Pass resource descriptors directly as creation dependencies. For singleton components, `read(Config)` or `write(Config)` selects the view passed to the factory. Systems that use a live dependency should declare it as a parameter alongside the resource.

Two readers of the same resource can share a stage. A writer runs in a separate stage from other users of that resource. Passing the descriptor directly to a system declares write access. An optional `conflictsWith(other, access)` callback adds conflicts when two descriptors access the same storage.

The main world publishes startup changes after its `init()` pass. Workers create their instances from the same factories and load startup state through `applyChanges(delta)`. Each worker applies a resource's initial delta before creating its dependents. Workers use the same hook for later `WorldSync` updates. Deltas can contain cloneable values and shared buffer references.

The runtime publishes deltas from main and workers before the next stage. `drainChanges()` returns pending local edits, and `applyChanges()` incorporates edits received from other threads. Each producer already holds its own edits. Keep order-dependent updates on one producer per stage. Concurrent producers should update disjoint regions or emit deltas that can be merged in any order.

A parallel writer must follow the resource's concurrency rules. For scheduler conflict checks, the resource receives the other parameter and its own access mode.

`ResourceLifecycle` describes optional `init()` and `dispose()` hooks. `ResourceChanges<TDelta>` describes the paired `drainChanges()` and `applyChanges(delta)` hooks. A worker-capable resource can provide both change hooks or omit both. A factory can return any instance that satisfies the hooks it provides.

Resources can define a synchronous `dispose()` or `[Symbol.dispose]()` on the instance. Each world runs its resource disposers in reverse dependency order during shutdown.
