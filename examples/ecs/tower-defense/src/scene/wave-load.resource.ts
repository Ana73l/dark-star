import { AssetStatus } from '@dark-star/assets';
import { resource } from '@dark-star/ecs';

/**
 * Tracks the entire formation, including each creature's movement clip.
 * Startup loads the first wave before play begins. A world without a renderer
 * leaves this resource ready so gameplay can advance without visual assets.
 */
export const WaveLoad = resource(
	(): { index: number; status: AssetStatus } => ({ index: 0, status: AssetStatus.Ready }),
	{ mainThreadOnly: true }
);
