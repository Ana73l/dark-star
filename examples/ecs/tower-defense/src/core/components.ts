import { float32, singleton, uint8, uint32 } from '@dark-star/ecs';

export const MatchPhase = {
	Preparation: 0,
	Assault: 1,
	Victory: 2,
	Defeat: 3,
	Stress: 4
} as const;

export const MatchState = singleton({ phase: uint8, paused: uint8 });
export const BaseHealth = singleton({ current: uint32, max: uint32 });
export const Time = singleton({ deltaSeconds: float32 });

/** Returns whether game time can advance for combat and movement systems. */
export const simulating = (match: { phase: number; paused: number }): boolean =>
	!match.paused && match.phase !== MatchPhase.Victory && match.phase !== MatchPhase.Defeat;
