import { event, uint16, uint64 } from '@dark-star/ecs';

/** Requests a campaign cell or a stress-test pad. */
export const BuildRequested = event({ column: uint16, row: uint16, pad: uint64 });
