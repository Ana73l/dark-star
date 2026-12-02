import type { World, WorldBuilder, WorldContext } from './world';

/**
 * Configures a world builder with the registrations and startup callbacks for a feature.
 *
 * @typeParam TWorld - World context supported by the plugin. Defaults to the main world.
 * @param worldBuilder - Builder receiving the registrations.
 */
export type Plugin<TWorld extends WorldContext = World> = (worldBuilder: WorldBuilder<TWorld>) => void;

