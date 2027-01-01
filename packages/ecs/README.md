# @dark-star/ecs

Build games and simulations in browsers, Node.js, and Deno. Attach typed data to entities, use systems to update it, and run independent work across workers.

## Installation

```sh
npm install @dark-star/ecs
```

```sh
pnpm add @dark-star/ecs
```

## Example

Spawn an entity and move it one step.

```js
import { EntityCommands, Startup, component, createWorld, f32, query, system, write } from '@dark-star/ecs';

const Position = component({ x: f32 });
const move = query()
	.with(Position)
	.select(write(Position))
	.system((rows) => {
		for (const [count, position] of rows) {
			for (let row = 0; row < count; row++) {
				position.x[row] += 1;
				console.log(position.x[row]); // 11
			}
		}
	});

const spawnPlayer = system([EntityCommands], (commands) => {
	commands.spawn([Position], (position) => {
		position.x = 10;
	});
});

const world = await createWorld()
	.registerComponent(Position)
	.registerSystem(move)
	.registerSystem(spawnPlayer, Startup)
	.build();

await world.tick();
```

## Documentation

- [Prefabs](https://ana73l.github.io/dark-star/guides/ecs/prefabs/)
- [Getting started](https://ana73l.github.io/dark-star/guides/ecs/)
- [System phases](https://ana73l.github.io/dark-star/guides/ecs/systems/phases/)
- [After-tick subscriptions and cleanup](https://ana73l.github.io/dark-star/guides/ecs/world/#read-the-world-after-a-tick)
- [Reactive systems](https://ana73l.github.io/dark-star/guides/ecs/systems/reactive/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/ecs/)
