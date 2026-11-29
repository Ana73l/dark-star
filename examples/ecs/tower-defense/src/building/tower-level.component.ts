import { component, uint8 } from '@dark-star/ecs';

/**
 * Index of a turret's purchased rank in the cannon upgrade tree.
 */
export const TowerLevel = component({ rank: uint8 });
