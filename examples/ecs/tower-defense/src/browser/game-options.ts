import { assert } from '@dark-star/ecs';

/** Keep the renderer and profiling flags while restoring the destination map's shadow defaults. */
const alternateModeUrl = (url: URL, stress: boolean): string => {
	const alternate = new URL(url);
	const params = alternate.searchParams;
	params.delete('shadows');
	if (stress) {
		params.delete('mode');
		params.delete('enemies');
	} else {
		params.set('mode', 'stress');
	}

	return alternate.href;
};

/** Read the launch URL once so the renderer, preset and HUD agree on the active settings. */
export const readGameOptions = (url: URL) => {
	const params = url.searchParams;
	const renderer = params.get('renderer') ?? 'webgl2';
	const stress = params.get('mode') === 'stress';
	assert(renderer === 'webgl2' || renderer === 'webgpu', 'Choose the WebGL2 or WebGPU backend');

	return {
		renderer,
		stress,
		profile: params.has('profile'),
		enemies: params.has('enemies') ? Number(params.get('enemies')) : undefined,
		shadows: params.has('shadows') ? params.get('shadows') === 'on' : undefined,
		alternateModeUrl: alternateModeUrl(url, stress)
	} as const;
};

export type GameOptions = ReturnType<typeof readGameOptions>;
