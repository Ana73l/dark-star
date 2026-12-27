# Relationships

A **relationship** links an [entity](entities.md) to a target. The ECS stores a link on the source entity as a **pair** of the relationship type and the target ID. [Queries](queries.md) can match those pairs to find connected entities.

For example, attaching `DockedTo(stationId)` to a ship records which station it is docked at. A query can find all ships docked at that station.

## Attach and remove a link

For a docking link that only needs the station's ID, declare it with `relationship()`. When a ship docks or departs, use [commands](commands.md) to attach or detach `DockedTo(stationId)` on the ship.

<!-- language-tabs -->

#### JavaScript

```js
import { relationship } from '@dark-star/ecs';

const DockedTo = relationship()
	.exclusive();

const dockShip = (commands, shipId, stationId) => {
	commands.attach(shipId, DockedTo(stationId));
};

const undockShip = (commands, shipId, stationId) => {
	commands.detach(shipId, DockedTo(stationId));
};
```

#### TypeScript

```ts
import { relationship, type EntityCommandBuffer, type EntityId } from '@dark-star/ecs';

const DockedTo = relationship()
	.exclusive();

const dockShip = (commands: EntityCommandBuffer, shipId: EntityId, stationId: EntityId) => {
	commands.attach(shipId, DockedTo(stationId));
};

const undockShip = (commands: EntityCommandBuffer, shipId: EntityId, stationId: EntityId) => {
	commands.detach(shipId, DockedTo(stationId));
};
```

<!-- /language-tabs -->

The pair takes a live target ID. When setup creates both ends of the link, use [ordered startup systems](world.md#startup-systems) so the first system's spawn commits before the second uses the target's ID.

If a station is destroyed during a commit, the registry removes incoming links and skips any pending attachments to that station. A ship that was about to switch from a live station to the destroyed one stays docked at its original station if the destruction takes effect first. Other edits to the ship still apply.

## Keep one target per entity

A ship can dock at one station at a time, while a station can host many ships. Calling `.exclusive()` on `DockedTo` enforces that rule on each ship. When the ship changes stations, attach the new pair directly. The registry removes the old pair in the same move, so there is no need to look up the previous station or queue a detach.

An exclusive pair can also carry data. For example, a ship's berth belongs to its current station.

```js
import { relationship, u32 } from '@dark-star/ecs';

const BerthAt = relationship({ berth: u32 })
	.exclusive();
```

Calling `commands.attach(shipId, BerthAt(stationId), { berth: 4 })` assigns berth 4 when the commands commit. Attaching the same target updates its fields in place. Switching targets starts with fresh data, so omitting the berth gives the new pair a value of zero.

By default, a relationship allows several targets. Configure it before registration, when the world captures its settings. If several systems choose a destination in one tick, settle on one target before queuing the attachment. Command buffers combine edits to the same pair, and the registry keeps the last target it receives for that relationship.

## Check for cycles

In a scene hierarchy, making a parent a child of its own descendant creates a loop. Combine `.acyclic()` with `.exclusive()` for a single-parent hierarchy, or use `.acyclic()` alone for a task that can depend on several other tasks.

```js
import { relationship } from '@dark-star/ecs';

const ChildOf = relationship()
	.exclusive()
	.acyclic();

const DependsOn = relationship()
	.acyclic();
```

When commands commit, the registry rejects a self-link or a direct link back to the source. It also checks for longer paths through the same relationship. If an attachment would close a detected cycle, the commit throws and the source keeps its previous link. Earlier edits in that commit can already have taken effect.

The check examines up to 64 candidates per new link to keep structural changes predictable. Deep or highly connected graphs can still contain cycles. Validate the full graph separately if the application requires a strict guarantee. The check runs only when adding a link and is independent of the query's `maxDepth`.

## Destroy parts with their owner

A turret belongs to its tower, while an enemy targeting the tower can choose another one. Use `.destroyWithTarget()` on the ownership relationship so destroying the tower also removes its turret and barrel. Leave `Targeting` at its default so the enemy survives.

```js
import { relationship } from '@dark-star/ecs';

const PartOf = relationship()
	.exclusive()
	.acyclic()
	.destroyWithTarget();

const Targeting = relationship();
```

Once the entities exist, attach each link to its **source**. The ID passed to the relationship is the **target**.

```js
commands.attach(turret, PartOf(tower));
commands.attach(barrel, PartOf(turret));
commands.attach(enemy, Targeting(tower));
```

With those links in place, a single `commands.destroy(tower)` takes effect at the next commit.

| Entity | Result |
| --- | --- |
| Tower | Destroyed by the command. |
| Turret | Destroyed because its target, the tower, was destroyed. |
| Barrel | Destroyed because its target, the turret, was destroyed. |
| Enemy | Keeps its other components and loses `Targeting(tower)`. |

Destruction follows ownership links through every level. A shared descendant or a cycle can lead back to the same entity, but the registry destroys it only once. If several targets are allowed, losing any one of them to destruction is enough to destroy the source.

To keep a turret when demolishing its tower, detach `PartOf(tower)` or attach `PartOf(newTower)` before the destruction takes effect. The exclusive relationship lets the turret switch owners in one edit. Destroying the turret itself leaves the tower standing.

[Reactive systems](systems/reactive.md#handle-removal-and-destruction) receive removals for destroyed parts and detached links. A relationship callback receives the original target ID even if the target is already gone.

## Size pages for small groups

The target ID is part of a pair, so two otherwise identical entities pointing to different targets occupy separate tables. This also applies to parts created from a [prefab](prefabs.md#spawn-related-entities). If every vehicle has two or three seats, a table for the seats of one vehicle may leave most of a standard 16 KiB page empty.

```js
import { relationship } from '@dark-star/ecs';

const SeatOf = relationship()
	.exclusive()
	.pageCapacity(4);
```

The first four seats with the same components and target share a compact page. A fifth seat starts another page. The limit controls allocation, so it places no limit on how many seats a vehicle can have.

Pass a positive integer. If several relationships share a table, the smallest configured capacity applies, capped at the number of rows that fit in a standard page. Leave the capacity unset for large groups, where larger batches reduce the number of pages a query visits.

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
import { Entity, WILDCARD_ID, query, relationship, type EntityId } from '@dark-star/ecs';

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
const DockedTo = relationship()
	.exclusive();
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
const ChildOf = relationship()
	.exclusive()
	.acyclic();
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
import {
	Entity, f32, query, read, relationship,
	type EntityCommandBuffer, type EntityId
} from '@dark-star/ecs';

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
