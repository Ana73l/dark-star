import { assert } from '@dark-star/misc';
import type { DescriptorMetadata } from '@dark-star/entities';

import type { World, WorldBuilder, WorldContext } from './world';

/**
 * Configures a world builder with the registrations and startup systems for a feature.
 *
 * @remarks Setup runs synchronously. Register asynchronous initialization in
 * the {@link Startup} phase with {@link WorldBuilder.registerSystem}.
 * @typeParam TWorld - World context supported by the plugin. Defaults to the main world.
 * @param worldBuilder - Builder receiving the registrations.
 * @returns The builder when setup returns a registration chain.
 */
export type PluginSetup<TWorld extends WorldContext = World> = (
    worldBuilder: WorldBuilder<TWorld>
) => void | WorldBuilder<WorldContext>;

/**
 * Descriptor that groups the registrations for a feature.
 *
 * @typeParam TWorld - World context supported by the plugin. Defaults to the main world.
 */
export interface Plugin<TWorld extends WorldContext = World> extends DescriptorMetadata {
    /** Synchronous setup invoked by {@link WorldBuilder.addPlugin}. */
    readonly setup: PluginSetup<TWorld>;

    /**
     * Updates the supplied metadata fields and returns this plugin for chaining.
     *
     * @param patch - Fields to update. An explicit `undefined` clears a field.
     */
    meta(patch: Partial<DescriptorMetadata>): this;
}

class PluginDescriptor<TWorld extends WorldContext> implements Plugin<TWorld> {
    #name?: string;
    #displayName?: string;
    #description?: string;

    constructor(public readonly setup: PluginSetup<TWorld>) {}

    get name(): string | undefined {
        return this.#name;
    }

    get displayName(): string | undefined {
        return this.#displayName;
    }

    get description(): string | undefined {
        return this.#description;
    }

    meta(patch: Partial<DescriptorMetadata>): this {
        if ('name' in patch) {
            const { name } = patch;
            assert(
                name === undefined || (typeof name === 'string' && name.trim().length > 0),
                'Plugin name must be a non-blank string'
            );
            this.#name = name;
        }
        if ('displayName' in patch) {
            this.#displayName = patch.displayName;
        }
        if ('description' in patch) {
            this.#description = patch.description;
        }
        return this;
    }
}

/**
 * Defines a plugin for {@link WorldBuilder.addPlugin}.
 *
 * @typeParam TWorld - World context supported by the plugin. Defaults to the main world.
 * @param setup - Synchronous callback that configures the builder.
 * @returns The plugin descriptor.
 */
export const plugin = <TWorld extends WorldContext = World>(
    setup: PluginSetup<TWorld>
): Plugin<TWorld> => {
    assert(typeof setup === 'function', 'Plugin setup must be a function');
    return new PluginDescriptor(setup);
};
