# Queries

A renderer may need every positioned mesh or sprite whose entity is visible. Register a filter through `registry.queries`, and the registry matches whole tables because every entity in a table has the same combination of components.

[Entity storage](Docs.md)

## Check whether an entity should render

Require a position and either a mesh or a sprite. Adding `Hidden` moves the entity to a table that the filter excludes.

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

Use required terms for data every match needs, alternatives for different ways to qualify, and exclusions for states such as `Hidden`.

| Term   | Matches                                               |
| ------ | ----------------------------------------------------- |
| `all`  | Every component in the set.                           |
| `some` | At least one component when the set contains entries. |
| `none` | No components from the set.                           |

## Read the result

The renderer can check one entity's eligibility or iterate every matching table. The result tracks newly matching tables, so the same registered query can be reused as entities change.

- **Registration.** Register components before using them in a filter. Use a [relationship pair](relationships.md) as a term when a link is part of the match.
- **Live matches.** Keep the query result to observe newly matching tables. The example registers the query before creating the entity.
- **Table membership.** `query.tableIds.has(registry.getEntityTableId(entity))` checks whether an entity's table matches. Check `registry.exists(entity)` when the ID may be stale.
- **Live rows.** A matching table can be empty. Use `page.count` for the number of live rows or read component data through the registry using a live entity ID.

## Relationship queries

A hierarchy tool can show the entities attached to one parent. Include the parent pair in the filter to match children that carry that exact link.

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
