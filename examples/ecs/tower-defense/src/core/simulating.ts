import { MatchPhase } from './match-state.component';

/**
 * Returns whether game time can advance for combat and movement systems.
 */
export const simulating = (match: { phase: number; paused: number }): boolean =>
	!match.paused && match.phase !== MatchPhase.Victory && match.phase !== MatchPhase.Defeat;
