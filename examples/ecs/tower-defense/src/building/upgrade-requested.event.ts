import { event, uint64 } from '@dark-star/ecs';

/** A request to upgrade the turret currently displayed in the tower inspector. */
export const UpgradeRequested = event({ tower: uint64 });
