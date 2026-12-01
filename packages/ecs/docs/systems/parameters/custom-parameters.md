# Custom parameters

A **custom parameter** supplies an application value that needs its own resolution or scheduling rules. A presentation system, for example, can receive the browser window as a parameter so the scheduler knows it has to run on main.

## Supply a main-thread value

Implement `MainParameter<T>` to provide a value available only on the main thread. The viewport parameter returns the browser window, and the system reads the current dimensions each time it runs.

<!-- language-tabs -->

#### JavaScript

```js
import { system } from '@dark-star/ecs';

const BrowserViewport = {
	mainThreadOnly: true,
	conflictsWith() {
		return false;
	},
	resolve() {
		return window;
	},
};

const reportViewport = system([BrowserViewport], (viewport) => {
	console.log(viewport.innerWidth, viewport.innerHeight);
});
```

#### TypeScript

```ts
import { system } from '@dark-star/ecs';
import type { MainParameter } from '@dark-star/ecs';

const BrowserViewport: MainParameter<Window> = {
	mainThreadOnly: true,
	conflictsWith() {
		return false;
	},
	resolve() {
		return window;
	},
};

const reportViewport = system([BrowserViewport], (viewport) => {
	console.log(viewport.innerWidth, viewport.innerHeight);
});
```

<!-- /language-tabs -->

Set `mainThreadOnly` to `true` and return the argument from `resolve(world)`. The resolver can use the main `World` when it needs to look up a service. `conflictsWith(other)` tells the scheduler whether access through this parameter overlaps with another parameter in a way that requires separate execution. The viewport example declares a read of browser dimensions, so it reports no conflicts of its own.

## Supply a worker-capable value

Implement `SharedParameter<T>` with `mainThreadOnly: false` when the value can resolve on every ECS thread. The resolver receives a `WorldContext` for the executing thread. Each thread resolves its own argument. If multiple threads need the same data, resolve a view over shared storage.

Return a value that can be reused by the system, such as a service or view. The executor can bind arguments ahead of time, so read values that change during a tick in the system callback. Declare any additional ECS data access through the appropriate parameters so the scheduler sees it.

See the API Reference for [`MainParameter<T>`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/mainparameter/) and [`SharedParameter<T>`](https://ana73l.github.io/dark-star/api/dark-star/ecs/interfaces/sharedparameter/).
