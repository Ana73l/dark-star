# Queries

Register a query through `registry.queries` to find tables that match a component filter. A table groups entities with the same component combination.

[Entity storage](Docs.md)

## Check whether an entity should render

Match positioned meshes and sprites. Adding `Hidden` removes the entity from the result.

```js
import { Registry, component, tag } from '@dark-star/entities';
import { float32 } from '@dark-star/schema';

const Position = component({ x: float32, y: float32 });
const Mesh = tag();
const Sprite = tag();
const Hidden = tag();
const registry = new Registry();
for (const filterComponent of [Position, Mesh, Sprite, Hidden]) {
	registry.registerComponent(filterComponent);
}

const visible = registry.queries.registerQuery({
	all: new Set([Position]),
	some: new Set([Mesh, Sprite]),
	none: new Set([Hidden])
});

const entityId = registry.createEntity([Position, Mesh]);
console.log(visible.tableIds.has(registry.getEntityTableId(entityId))); // true

registry.attachComponent(entityId, Hidden);
console.log(visible.tableIds.has(registry.getEntityTableId(entityId))); // false
```

## Filter terms

| Term   | Matches                                               |
| ------ | ----------------------------------------------------- |
| `all`  | Every component in the set.                           |
| `some` | At least one component when the set contains entries. |
| `none` | No components from the set.                           |

## Read the result

- **Registration.** Register components before using them in a filter. Use a [relationship pair](relationships.md) as a term when a link is part of the match.
- **Live matches.** Keep the query result to observe newly matching tables. The example registers the query before creating the entity.
- **Table membership.** `query.tableIds.has(registry.getEntityTableId(entity))` checks whether an entity's table matches. Check `registry.exists(entity)` when the ID may be stale.
- **Live rows.** A matching table can be empty. Use `page.count` for the number of live rows or read component data through the registry using a live entity ID.

## Relationship queries

Include a relationship pair in the filter to match a link. This query finds entities linked to a specific parent.

```js
import { Registry, relationship } from '@dark-star/entities';

const ChildOf = relationship();
const registry = new Registry();
registry.registerComponent(ChildOf);

const parentId = registry.createEntity();
const children = registry.queries.registerQuery({
	all: new Set([ChildOf(parentId)]),
	some: new Set(),
	none: new Set()
});

const entityId = registry.createEntity([ChildOf(parentId)]);
console.log(children.tableIds.has(registry.getEntityTableId(entityId))); // true
```

- **Any target.** Use `ChildOf(WILDCARD_ID)` in the filter to match entities with a `ChildOf` link to any target. Import `WILDCARD_ID` from `@dark-star/entities`.
- **Changing targets and following links.** An ECS selector can find children for a different parent each time it runs. Use `ChildOf('$parent')` in the query and pass `{ parent: parentId }` to `iterate()`. See [ECS relationships](../../ecs/docs/relationships.md#traverse-a-hierarchy) to follow more than one link.

See [`QueryFilter`](https://ana73l.github.io/dark-star/api/dark-star/entities/type-aliases/queryfilter/) and [`QueryRegistry`](https://ana73l.github.io/dark-star/api/dark-star/entities/classes/queryregistry/) in the API Reference.
