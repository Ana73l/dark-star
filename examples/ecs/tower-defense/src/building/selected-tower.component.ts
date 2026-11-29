import { singleton, uint16, uint64 } from '@dark-star/ecs';

export const SelectedTower = singleton({ id: uint64, column: uint16, row: uint16 });
