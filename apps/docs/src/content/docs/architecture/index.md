---
title: Architecture
description: How storage, scheduling, and worker synchronization fit together.
---

When a tick moves thousands of entities, the scheduler can assign batches to several threads. Each job updates its assigned rows in shared component storage. The main thread applies operations that change which rows exist and publishes the storage updates workers need for later jobs.

## Storage

Projectiles with the same components can be stored together, so a query can decide whether the entire group matches. `@dark-star/entities` stores each combination in a table and divides its rows into **pages**. Every row represents one entity, and `@dark-star/schema` defines its component data layout in the page's buffers.

An entity can move between tables when its components change. The entity index maps its ID to its current row, while queries match tables and read them a page at a time.

## Scheduling

An impact system may need the position written by movement, while an independent job can run alongside it. The scheduler uses declared reads, writes, and `before()` or `after()` rules to group compatible work. With workers enabled, the main thread and workers can take different jobs, including separate groups of rows from an eligible parallel query.

## Synchronization

Spawning a projectile or adding a component can change where rows are stored. The main thread applies these changes at a **commit** and sends workers the metadata they need to find those rows. Ordinary field reads and writes use the shared buffers directly.

Queued entity changes take effect at the start or end of a tick, or at an explicit commit when a later system needs them in the same tick. Worker events and resource updates become visible at stage boundaries between groups of systems. See the [commands guide](../guides/ecs/commands/) for examples.
