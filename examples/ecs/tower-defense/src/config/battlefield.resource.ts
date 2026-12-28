import { resource } from '@dark-star/ecs';

import { campaign } from './campaign';

/**
 * Main-thread systems read the selected map and wave definitions from this resource.
 * Workers receive the resulting component values through the normal world snapshot.
 */
export const Battlefield = resource(() => campaign, { mainThreadOnly: true });
