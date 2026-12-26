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
import { EntityCommands, component, createWorld, f32, query, write } from '@dark-star/ecs';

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

const world = await createWorld()
	.registerComponent(Position)
	.registerSystem(move)
	.onStartup([EntityCommands], (commands) => {
		commands.spawn([Position], (position) => {
			position.x = 10;
		});
	})
	.build();

await world.tick();
```

## Documentation

- [Getting started](https://ana73l.github.io/dark-star/guides/ecs/)
- [Reactive systems](https://ana73l.github.io/dark-star/guides/ecs/systems/reactive/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/ecs/)
