# Architecture

The ECS runtime is layered:

1) Entities (@dark-star/entities)
   - Archetype tables and pages
   - Component metadata and ids
   - Query registry and table matching

2) ECS (@dark-star/ecs)
   - World lifecycle and builders
   - System scheduling and execution
   - Query selectors and results
   - Command buffers and synchronization
   - Worker runtime and synchronization payloads

Both executors apply pending main-thread commands before running systems and commit remaining commands at tick end. An ordered system can also call `world.sync.commit()` for mid-tick visibility.

The local executor runs systems in order. The pooled executor dispatches systems and query shards in stages and publishes pending events and resource deltas after each stage. The main thread applies structural changes and publishes new tables, table pages, and entity index pages to the workers.
