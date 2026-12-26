# Relationships

A scene hierarchy needs to say which entity is the parent of each child. A **relationship** connects a source entity to a target, and the registry stores that link as a pair. Attach `ChildOf(parentId)` to the child so queries can find children of that particular parent.

[Entity storage](Docs.md)

## Link an entity to a parent

Create the parent first so its live ID is available when attaching the pair to the child.

```js
import { Registry, relationship } from '@dark-star/entities';

const ChildOf = relationship()
	.exclusive()
	.acyclic();
const registry = new Registry();
registry.registerComponent(ChildOf);

const parentId = registry.createEntity();
const entityId = registry.createEntity();
registry.attachComponent(entityId, ChildOf(parentId));
```

## Change a parent

Each child has at most one parent when `ChildOf` is exclusive. Attaching a different parent replaces the previous link in a single table move. Other components stay with the child, and removing the new link leaves the child without a parent.

```js
import { Registry, relationship } from '@dark-star/entities';

const ChildOf = relationship()
	.exclusive()
	.acyclic();

const registry = new Registry();
registry.registerComponent(ChildOf);

const ship = registry.createEntity();
const station = registry.createEntity();
const crate = registry.createEntity([ChildOf(ship)]);

registry.attachComponent(crate, ChildOf(station));
console.log(registry.hasComponent(crate, ChildOf(ship))); // false
console.log(registry.hasComponent(crate, ChildOf(station))); // true
```

Calling `registry.attachComponent(station, ChildOf(crate))` now throws because the crate already points to the station. The check runs before moving the source, so a failed attachment leaves its existing links intact.

## Configure a relationship

By default, sources can link to several targets and cycles are allowed. Each method returns the same descriptor. The registry captures its settings on the first `registerComponent()` call.

| Method | Effect |
| --- | --- |
| `exclusive(enabled = true)` | Keeps one target per source for this relationship. Many sources can share a target. |
| `acyclic(enabled = true)` | Rejects self-links, direct reverse links and detected longer cycles through this relationship. |
| `pageCapacity(rows)` | Limits how many sources with the same component set and target fit on one page. Pass a positive safe integer. |

Cycle checks follow up to 64 candidates per new link and skip unrelated relationship types. A long or branching path can exceed that budget. Applications that require proof of acyclicity should validate the complete graph. Reading or iterating existing links adds no cycle checks.

## Allocate smaller pages

Each parent contributes a distinct pair ID to the child's table type. When a parent usually has just a few children, smaller pages reduce unused space across those tables.

```js
import { Registry, relationship } from '@dark-star/entities';

const WheelOf = relationship()
	.exclusive()
	.pageCapacity(4);

const registry = new Registry();
registry.registerComponent(WheelOf);

const truck = registry.createEntity();
registry.createEntity(6, [WheelOf(truck)]);
```

The six wheels occupy two pages with room for four rows each. When a table contains several pairs with different limits, the smallest limit wins. The normal 16 KiB layout still bounds the number of rows a page can hold. A smaller capacity saves memory for sparse groups, while a larger capacity lets queries process more rows per batch.

## Store data on a link

A location can have several outgoing routes with different lengths. Store the distance on each pair so the destination determines which route value the registry reads.

```js
import { Registry, relationship } from '@dark-star/entities';
import { float32 } from '@dark-star/schema';

const RouteTo = relationship({ distance: float32 });
const registry = new Registry();
registry.registerComponent(RouteTo);

const sourceId = registry.createEntity();
const destinationId = registry.createEntity();
registry.attachComponent(sourceId, RouteTo(destinationId), { distance: 12.5 });

console.log(registry.getComponent(sourceId, RouteTo(destinationId))?.distance); // 12.5
```

An exclusive relationship can also carry data. Attaching the same pair with new values updates its fields in place. Replacing the target creates a fresh pair with zeroed fields unless the attachment supplies values. If a creation shape lists several targets of one exclusive relationship, the last target in declaration order survives.

## Match and remove links

When a source stops referring to a target, detach that exact pair. If the target is destroyed, the registry finds and removes its incoming links.

- **Registration.** Register the relationship. Pass a target ID or registered component to create a pair.
- **Removal.** Detach a specific pair with `detachComponent(source, pair)`. Destroying a target removes its incoming pairs while keeping the former source entities live.

See [Relationship queries](queries.md#relationship-queries) for exact targets, wildcards, and traversal.

See [`relationship()`](https://ana73l.github.io/dark-star/api/dark-star/entities/functions/relationship/) and [`QueryRegistry.registerQuery()`](https://ana73l.github.io/dark-star/api/dark-star/entities/classes/queryregistry/#registerquery) in the API Reference.
