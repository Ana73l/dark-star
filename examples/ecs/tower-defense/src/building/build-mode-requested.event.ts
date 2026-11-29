import { event, uint8 } from '@dark-star/ecs';

export const BuildModeRequested = event({ toggle: uint8 });
