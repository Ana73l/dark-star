import { plugin } from '@dark-star/ecs';

import { Assets } from './assets.resource';

/**
 * Registers the {@link Assets} resource for a world.
 *
 * @remarks
 * Install this plugin in a world bootstrap or from a plugin that contributes
 * asset loaders. The world creates its own manager when built and disposes
 * of it when the world shuts down.
 *
 * @example
 * ```ts
 * import { AssetsPlugin } from '@dark-star/assets/ecs';
 * import { createWorld } from '@dark-star/ecs';
 *
 * export default () =>
 * 	createWorld()
 * 		.addPlugin(AssetsPlugin);
 * ```
 */
export const AssetsPlugin = plugin((builder) => {
	builder.registerResource(Assets);
}).meta({
	name: '@dark-star/assets/AssetsPlugin',
	displayName: 'Assets',
	description: 'Registers a world-local asset manager.'
});
