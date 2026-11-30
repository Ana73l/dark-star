---
title: Architecture
description: How storage, scheduling, and worker synchronization fit together.
---

`@dark-star/ecs` brings together entity storage, a scheduler, and workers. Storage holds the data. The scheduler decides when systems run. Workers can take some of that work.

## Storage

`@dark-star/entities` groups entities with the same components into a table. Each row belongs to one entity. A **page** holds a group of rows, and `@dark-star/schema` describes how that data is stored in a buffer.

An index maps entity IDs to their current rows. Queries check which tables match, then read those tables a page at a time.

## Scheduling

Each system declares what it reads and writes. The scheduler uses those declarations and any `before()` or `after()` rules to group work that can run together. With workers enabled, main and workers can take different jobs. A compatible parallel query can give each job a different group of rows.

## Synchronization

Main applies changes that add or remove entities or change which components they have. Workers use shared buffers for direct reads and writes. When main changes the layout, it sends workers the information they need to find the new rows.

Queued entity changes take effect at the start or end of a tick, or at an explicit commit. Workers' events and resource updates become visible between groups of systems. See the [commands guide](../guides/ecs/commands/) for examples.
