import { Show, createComponent, createContext, useContext } from 'solid-js';
import type { JSX, ParentProps } from 'solid-js';

import { assert, type World } from '@dark-star/ecs';

import { WorldSubscriptions } from './subscriptions';

/**
 * @internal
 *
 * The context carries the connection for the nearest provider. No world is
 * stored globally, so independent games and nested previews can coexist.
 */
const WorldContext = createContext<WorldSubscriptions>();

/**
 * Properties accepted by {@link WorldProvider}.
 */
export type WorldProviderProps = ParentProps<{
	/** A built world advanced and disposed by the application. */
	readonly world: World;
}>;

/**
 * Connects Solid children to a running ECS world.
 *
 * @remarks The provider subscribes once for the subtree and publishes snapshots
 *   in a single Solid batch after each successful tick. Replacing the world
 *   recreates the subtree and releases the old subscriptions. Unmounting leaves
 *   the world running, so the application can mount another interface later.
 * @param props - The simulation and the Solid children that consume it.
 * @returns The children rendered inside the world context.
 */
export const WorldProvider = (props: WorldProviderProps): JSX.Element => {
	return Show({
		get when() {
			return props.world;
		},
		keyed: true,
		children: world => createComponent(WorldContext.Provider, {
			value: new WorldSubscriptions(world),
			get children() {
				return props.children;
			}
		})
	});
};

/**
 * @internal
 *
 * Resolves the provider while the calling component still has its Solid owner.
 *
 * @returns The connection shared by the current subtree.
 * @throws When a hook runs outside a WorldProvider.
 */
export const useSubscriptions = (): WorldSubscriptions => {
	const subscriptions = useContext(WorldContext);
	assert(subscriptions, 'Dark Star hooks require a WorldProvider');

	return subscriptions;
};

/**
 * Returns the world owned by the nearest {@link WorldProvider}.
 *
 * @remarks Use the world for one-off actions such as `world.execute()`.
 *   Reading the world directly does not subscribe a component to changes.
 * @returns The same world instance that the application passed to the provider.
 */
export const useWorld = (): World => useSubscriptions().world;
