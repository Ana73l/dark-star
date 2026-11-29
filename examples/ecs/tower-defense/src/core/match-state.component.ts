import { singleton, uint8 } from '@dark-star/ecs';

export const MatchPhase = {
	Preparation: 0,
	Assault: 1,
	Victory: 2,
	Defeat: 3,
	Stress: 4
} as const;

export const MatchState = singleton({ phase: uint8, paused: uint8 });
