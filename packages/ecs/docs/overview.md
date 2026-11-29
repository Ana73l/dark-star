# Overview

@dark-star/ecs composes the data model from @dark-star/entities with a scheduling layer, world lifecycle, and worker integration. The package is intended to be the single import surface for most ECS usage.

Core building blocks:
- World: owns registries, systems, events, commands, threads, and sync.
- System: a function with declared parameters (queries, access, commands, resources).
- Query selector: typed selection and iteration over archetype tables.
- Commands: staged structural changes applied at sync points.
- Events: paged streams for main-thread and worker messaging.

Most APIs are exposed via `@dark-star/ecs` and re-exported from the underlying packages.
