import type { WorldContext, World, WorldBuilder } from './world';

/**
 * @internal
 *
 * Adds a related set of registrations to a world builder.
 *
 * @typeParam TWorld - World context built with the plugin.
 * @param worldBuilder - Builder receiving the registrations.
 */
export type Plugin<TWorld extends WorldContext = World> = (worldBuilder: WorldBuilder<TWorld>) => void;

