import { singleton, uint16, uint8 } from '@dark-star/ecs';

export const BuildPreview = singleton({ cell: uint8, column: uint16, row: uint16 });
