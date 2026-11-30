# Architecture

`@dark-star/entities` stores entities. It groups entities with the same components into tables and breaks each table into groups of rows called pages. Queries use the tables to find matching data.

`@dark-star/ecs` runs systems on top of that storage. A world can run systems on main or share work with workers. The scheduler uses each system's declared reads, writes, and order to decide which jobs can run together.

The ECS applies queued changes at the start and end of a tick. A system can also call `world.sync.commit()` when another system needs those changes in the same tick. Main applies changes to entity storage and tells the workers how to find the affected data. Workers share events and resource updates between groups of systems.

See [Architecture](https://ana73l.github.io/dark-star/architecture/) and [Commands](commands.md) for more detail.
