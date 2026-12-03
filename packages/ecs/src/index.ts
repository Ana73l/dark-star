/**
 * @packageDocumentation
 *
 * Worlds, systems, queries, and scheduling for games and simulations.
 *
 * `@dark-star/ecs` also exports APIs defined by
 * [Entities](https://ana73l.github.io/dark-star/api/dark-star/entities/),
 * [Schema](https://ana73l.github.io/dark-star/api/dark-star/schema/), and
 * [Threads](https://ana73l.github.io/dark-star/api/dark-star/threads/).
 */
export * from '@dark-star/misc';
export * from '@dark-star/schema';
export * from '@dark-star/entities';
export * from '@dark-star/threads';

export { Archetype, archetype } from './archetype';
export { plugin } from './plugin';
export type { Plugin, PluginSetup } from './plugin';
export * from './system';
export * from './access';
export * from './query';
export * from './world';
export * from './resource';
export * from './event';
export * from './threads';
export * from './worker';
export * from './commands';
export * from './entity-lookup';
