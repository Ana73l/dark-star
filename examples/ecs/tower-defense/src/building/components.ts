import { singleton, tag, uint8, uint16, uint64 } from '@dark-star/ecs';

export const BuildPad = tag();

export const Purchase = {
	None: 0,
	Built: 1,
	Occupied: 2,
	InsufficientGold: 3,
	Paused: 4,
	ChoosePad: 5,
	Blocked: 6,
	Upgraded: 7
} as const;

export const BuildResult = singleton({ status: uint8, mode: uint8 });
export const BuildPreview = singleton({ cell: uint8, column: uint16, row: uint16 });
export const SelectedTower = singleton({ id: uint64, column: uint16, row: uint16 });
