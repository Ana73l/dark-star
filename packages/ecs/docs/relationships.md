# Relationships

A **relationship** links an [entity](entities.md) to a target. The ECS stores a link on the source entity as a **pair** of the relationship type and the target ID. [Queries](queries.md) can match those pairs to find connected entities.

For example, attaching `DockedTo(stationId)` to a ship records which station it is docked at. A query can find all ships docked at that station.

## Attach and remove a link

For a docking link that only needs the station's ID, declare it with `relationship()`. When a ship docks or departs, use [commands](commands.md) to attach or detach `DockedTo(stationId)` on the ship.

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

The pair takes a live target ID. If setup creates both ends of the link, [ordered startup callbacks](world.md#startup-callbacks) let the target's spawn commit before the callback that uses its ID.

## Match a fixed target or any target

An inventory view can find the items of one owner, while a cleanup system may need every item with an owner. Pass a specific ID for an exact match or `WILDCARD_ID` to match a link to any owner. In both cases, the selection below returns IDs of the source entities.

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

To inspect one carrier at a time, write a single query for docked ships and supply a different carrier ID for each iteration. A name such as `$carrier` declares a target variable whose value is supplied when the callback calls `iterate()`.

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
		for (const [carrierCount, carrierIds] of carriers) {
			for (let carrierRow = 0; carrierRow < carrierCount; carrierRow++) {
				const carrier = carrierIds[carrierRow];
				for (const [shipCount, shipIds] of ships.iterate({ carrier })) {
					for (let shipRow = 0; shipRow < shipCount; shipRow++) {
						console.log('Docked ship:', shipIds[shipRow], 'carrier:', carrier);
					}
				}
			}
		}
	});
```

The binding object uses `carrier` without the `$`. TypeScript infers the binding name. Passing the selector as a system parameter lets the scheduler account for its access. `DockedTo('$this')` expresses a self-link because `$this` is the entity matched by the query.

## Traverse a hierarchy

A scene node may have children and grandchildren that all need updating. Use `maxDepth` to control how far the query follows parent links. A child is one link from the root, while a grandchild is two links away.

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
		for (const [rootCount, rootIds] of roots) {
			for (let rootRow = 0; rootRow < rootCount; rootRow++) {
				const root = rootIds[rootRow];
				for (const [descendantCount, descendantIds] of subtree.iterate({ root })) {
					for (let descendantRow = 0; descendantRow < descendantCount; descendantRow++) {
						console.log('Descendant:', descendantIds[descendantRow], 'root:', root);
					}
				}
			}
		}
	});
```

`$this` is the entity the query returns. Here the query checks whether following its parent links leads to the supplied root. Swap the two arguments to follow links from a supplied source. Use `maxDepth: Infinity` to follow links at any depth. See [Parallel relationship queries](systems.md#parallel-relationship-queries) for worker scheduling.

## Store data on a link

One location can have routes to several destinations, each with a different distance. Pass a schema to `relationship()` so each pair stores its own distance. A selector can read the pair's fields when the query requires that pair.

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

See [`relationship()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/relationship/) and [`RelationshipQueryResult`](https://ana73l.github.io/dark-star/api/dark-star/ecs/classes/relationshipqueryresult/) in the API Reference.
