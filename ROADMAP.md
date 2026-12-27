# Dark Star ECS roadmap

## Planned for `@dark-star/ecs` v0.1

- [ ] **Prefabs and entity cloning** — Spawn entities from reusable component defaults and copy an existing entity into a new one with its own ID. Define which values can be overridden and how cloning handles relationships and entity references.
- [x] **Relationship deletion policies** — Incoming links detach by default. [`.destroyWithTarget()`](packages/ecs/docs/relationships.md#destroy-parts-with-their-owner) cascades destruction through owned entities for both direct registry calls and deferred commands.

## Open for discussion

- [ ] **Run conditions** — Decide how systems can declare when to run, how often conditions are evaluated, and how they interact with scheduling, tick rates, and intervals.
- [ ] **Deterministic execution guarantees** — Define which outcomes should be reproducible across repeated runs and different worker counts. Consider system ordering, deferred commands, event delivery, and floating-point reductions separately.
