import { singleton, uint8 } from '@dark-star/ecs';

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
