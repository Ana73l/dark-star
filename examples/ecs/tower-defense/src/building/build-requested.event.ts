import { event, uint16, uint64 } from '@dark-star/ecs';

/** Request a grid cell by column and row, or identify an individual build pad by its entity ID. */
export const BuildRequested = event({ column: uint16, row: uint16, pad: uint64 });
