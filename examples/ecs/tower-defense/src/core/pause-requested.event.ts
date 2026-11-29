import { event, uint8 } from '@dark-star/ecs';

export const PauseRequested = event({ toggle: uint8 });
