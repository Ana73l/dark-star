# @dark-star/solid

SolidJS bindings for Dark Star ECS. Display a score, follow the selected entity, or send a command from a button while the game keeps its own simulation loop.

## Install

Install alongside the two peer dependencies, `@dark-star/ecs` and `solid-js`.

```sh
npm install @dark-star/solid @dark-star/ecs solid-js
```

```sh
pnpm add @dark-star/solid @dark-star/ecs solid-js
```

## Usage

Pass a built world to `WorldProvider` in a Solid application. Every world provides the `Time` singleton, so a clock needs no gameplay setup.

```jsx
import { render } from 'solid-js/web';
import { Time, createWorld } from '@dark-star/ecs';
import { WorldProvider, useSingleton } from '@dark-star/solid';

const Clock = () => {
	const seconds = useSingleton(Time, time => Math.floor(time.elapsedSeconds));

	return <span>{seconds() ?? 0} seconds</span>;
};

const world = await createWorld().build();
const unmount = render(() => (
	<WorldProvider world={world}>
		<Clock />
	</WorldProvider>
), document.body);

world.onDispose(unmount);
await world.tick(1);
```

The provider connects directly to the running world. Keep calling `world.tick(deltaSeconds)` in the game loop. After each successful tick, Solid receives changed snapshots in one batch. Unmounting releases the subscriptions and leaves the world running.

| API | Use |
| --- | --- |
| `useWorld()` | Access the nearest provider's world. |
| `useSingleton(Score)` | Observe a world singleton. |
| `useComponent(selectedId, Health)` | Observe a fixed entity or follow an ID accessor. |
| `useHas(selectedId, Stunned)` | Check whether a tag or component is present. |
| `useCount(enemies)` | Track the number of matches without building an array of IDs. |
| `useQuery(enemies)` | Track the ordered IDs matching a query. |
| `useEmit(UpgradeRequested)` | Send a registered event between simulation steps. |

### Count matching entities

Use `useCount()` for a HUD counter and `useQuery()` for a list of individual entities. Reuse the game's query across controls so the provider can share the count.

```jsx
import { query, tag } from '@dark-star/ecs';
import { useCount } from '@dark-star/solid';

const Enemy = tag();
const enemies = query()
	.with(Enemy);

const EnemyCounter = () => {
	const remaining = useCount(enemies);

	return <span>{remaining()} enemies left</span>;
};
```

## Documentation

- [SolidJS guide](https://ana73l.github.io/dark-star/plugins/solid/)
- [API Reference](https://ana73l.github.io/dark-star/api/dark-star/solid/)
- [World lifecycle](https://ana73l.github.io/dark-star/guides/ecs/world/#read-the-world-after-a-tick)
