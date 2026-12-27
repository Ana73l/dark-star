# ECS Guide

See [Getting started](getting-started.md) to create a world and run a movement system.

## Core concepts

- [Entities](entities.md). Spawn entities and use their IDs.
- [Components](components.md). Define typed fields, tags, and singletons.
- [Systems](systems.md). Declare access and order systems.
- [Queries](queries.md). Match entities and select which data to read or write.
- [World](world.md). Configure a builder and run the world from application code.
- [Prefabs](prefabs.md). Spawn entities and their related parts with reusable defaults.
- [Resources](resources.md). Inject application state and share data across workers.
- [Multithreading](threading.md). Bootstrap workers and split work across threads.
- [Relationships](relationships.md). Connect entities, bind query targets, and traverse a hierarchy.
- [Commands and structural changes](commands.md). Spawn, update, and remove entities at sync points.
- [Events](events.md). Publish and read event data from systems.
- [Plugins](plugins.md). Group the registrations for a feature and compose plugins.

See the [API Reference](https://ana73l.github.io/dark-star/api/dark-star/ecs/) for individual types and methods. The [Architecture guide](https://ana73l.github.io/dark-star/architecture/) covers storage, scheduling, and synchronization.
