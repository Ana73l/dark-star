export const FIRST_WAVE_DELAY = 20;
export const NEXT_WAVE_DELAY = 12;

/** Campaign wave composition in order of arrival. */
export const WAVES = [
	{ count: 30, rate: 2.6, lanes: 6, health: 24, speed: 16 },
	{ count: 54, rate: 3.8, lanes: 10, health: 28, speed: 17 },
	{ count: 80, rate: 5, lanes: 14, health: 36, speed: 19 },
	{ count: 108, rate: 6.3, lanes: 14, health: 46, speed: 21 },
	{ count: 138, rate: 7.6, lanes: 14, health: 58, speed: 22 }
] as const;
