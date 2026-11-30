# Relationships

A relationship connects one entity to another. For example, `DockedTo(stationId)` links a ship to a station. The link is called a **pair** because it combines the kind of relationship and the target.

## Attach and remove a link

`relationship()` declares a link with no payload. This example uses the [command buffer](commands.md) that an input or simulation callback receives. Attaching `DockedTo(stationId)` adds the pair to the ship. Detaching that same pair removes the link to that station.

<!-- language-tabs -->

#### JavaScript

```js
import { relationship } from '@dark-star/ecs';

const DockedTo = relationship();

const dockShip = (commands, shipId, stationId) => {
	commands.attach(shipId, DockedTo(stationId));
};

const undockShip = (commands, shipId, stationId) => {
	commands.detach(shipId, DockedTo(stationId));
};
```

#### TypeScript

```ts
import { relationship } from '@dark-star/ecs';
import type { EntityCommandBuffer, EntityId } from '@dark-star/ecs';

const DockedTo = relationship();

const dockShip = (commands: EntityCommandBuffer, shipId: EntityId, stationId: EntityId) => {
	commands.attach(shipId, DockedTo(stationId));
};

const undockShip = (commands: EntityCommandBuffer, shipId: EntityId, stationId: EntityId) => {
	commands.detach(shipId, DockedTo(stationId));
};
```

<!-- /language-tabs -->

Pass a live target ID. Use [ordered startup callbacks](world.md#startup-callbacks) when the target and source are created during setup and the source needs the target's committed ID.

## Match a fixed target or any target

Supply a specific ID for an owner-specific query. Supply `WILDCARD_ID` to match any owner. Each selector returns IDs of the source entities.

<!-- language-tabs -->

#### JavaScript

```js
import { Entity, WILDCARD_ID, query, relationship } from '@dark-star/ecs';

const OwnedBy = relationship();
const ownedBy = (ownerId) => {
	return query()
		.with(OwnedBy(ownerId))
		.select(Entity);
};

const ownedByAnyone = query()
	.with(OwnedBy(WILDCARD_ID))
	.select(Entity);
```

#### TypeScript

```ts
import { Entity, WILDCARD_ID, query, relationship } from '@dark-star/ecs';
import type { EntityId } from '@dark-star/ecs';

const OwnedBy = relationship();
const ownedBy = (ownerId: EntityId) => {
	return query()
		.with(OwnedBy(ownerId))
		.select(Entity);
};

const ownedByAnyone = query()
	.with(OwnedBy(WILDCARD_ID))
	.select(Entity);
```

<!-- /language-tabs -->

A wildcard filter answers whether a matching link exists. Bind a target when the callback needs to reuse the selector with a specific owner.

## Bind a target at runtime

Use a name beginning with `$` when the target will be supplied later. The first selector finds carrier ships. The second finds ships docked to whichever carrier ID you pass to `iterate()`.

```js
import { Entity, query, relationship, tag } from '@dark-star/ecs';

const Carrier = tag();
const DockedTo = relationship();
const dockedShips = query()
	.with(DockedTo('$carrier'))
	.select(Entity);

const inspectFleet = query()
	.with(Carrier)
	.select(Entity)
	.system([dockedShips], (carriers, ships) => {
		carriers.each(({ id: carrier }) => {
			ships
				.iterate({ carrier })
				.each(({ id }) => {
					console.log('Docked ship:', id, 'carrier:', carrier);
				});
		});
	});
```

The binding object uses `carrier` without the `$`. TypeScript infers the binding name. Passing the selector as a system parameter lets the scheduler account for its access. `DockedTo('$this')` expresses a self-link because `$this` is the entity matched by the query.

## Traverse a hierarchy

Use `maxDepth` to control how many links a query can follow. In this example, a child is one link from the root and a grandchild is two links away.

```js
import { Entity, query, relationship, tag } from '@dark-star/ecs';

const SceneRoot = tag();
const ChildOf = relationship();
const descendants = query()
	.with(ChildOf('$this', '$root', { maxDepth: 2 }))
	.select(Entity);

const inspectHierarchy = query()
	.with(SceneRoot)
	.select(Entity)
	.system([descendants], (roots, subtree) => {
		roots.each(({ id: root }) => {
			subtree
				.iterate({ root })
				.each(({ id }) => {
					console.log('Descendant:', id, 'root:', root);
				});
		});
	});
```

`$this` is the entity the query returns. Here the query checks whether following its parent links leads to the supplied root. Swap the two arguments to follow links from a supplied source. Use `maxDepth: Infinity` to follow links at any depth. See [Parallel relationship queries](systems.md#parallel-relationship-queries) for worker scheduling.

## Store data on a link

Pass a schema to `relationship()` when each link carries data. A route stores its distance on the pair for a particular destination. A selector can read the pair's fields when that pair is a required term.

<!-- language-tabs -->

#### JavaScript

```js
import { Entity, f32, query, read, relationship } from '@dark-star/ecs';

const RouteTo = relationship({ distance: f32 });

const setRoute = (commands, originId, destinationId, distance) => {
	commands.attach(originId, RouteTo(destinationId), { distance });
};

const routesTo = (destinationId) => {
	const route = RouteTo(destinationId);
	return query()
		.with(route)
		.select(Entity, read(route));
};
```

#### TypeScript

```ts
import { Entity, f32, query, read, relationship } from '@dark-star/ecs';
import type { EntityCommandBuffer, EntityId } from '@dark-star/ecs';

const RouteTo = relationship({ distance: f32 });

const setRoute = (commands: EntityCommandBuffer, originId: EntityId, destinationId: EntityId, distance: number) => {
	commands.attach(originId, RouteTo(destinationId), { distance });
};

const routesTo = (destinationId: EntityId) => {
	const route = RouteTo(destinationId);
	return query()
		.with(route)
		.select(Entity, read(route));
};
```

<!-- /language-tabs -->

See [`relationship()`](https://ana73l.github.io/dark-star/api/dark-star/ecs/functions/relationship/) and [`RelationshipQueryResult`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/relationshipqueryresult/) in the API Reference.
