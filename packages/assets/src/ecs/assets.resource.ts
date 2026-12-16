import { resource } from '@dark-star/ecs';

import { AssetManager } from '../asset-manager';

/**
 * The asset manager owned by the main world.
 *
 * @remarks
 * Resource factories that depend on `Assets` can register asset paths or
 * contribute format loaders. Every resource factory runs before resource
 * initialization starts, so loaders added during creation are available
 * to preload calls in initialization or startup.
 *
 * Use `read(Assets)` for queries such as status checks and `write(Assets)`
 * for operations that change registrations or load state. Workers can
 * use asset IDs stored in shared components. The decoded values live in
 * the main-world manager's stores.
 */
export const Assets = resource(() => new AssetManager());
