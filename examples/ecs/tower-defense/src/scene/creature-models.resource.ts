import type { AssetIds } from '@dark-star/assets';
import { resource } from '@dark-star/ecs';
import { model } from '@dark-star/graphics';

import { creatures, roster } from '../config/creatures';

/** Every generated level shares the same baked motion as its full-detail model. */
const animated = (file: string, move: string) =>
	model(new URL(`../../assets/enemies/${file}.glb`, import.meta.url).href)
		.autoLods(
			{ distance: 45, ratio: 0.4 },
			{ distance: 90, ratio: 0.13 },
			{ distance: 190, ratio: 0.04 },
			{ distance: 560, ratio: 0.008 }
		)
		.bakeBones()
		.clips({ move });

/** Map the imported clip names to one movement slot shared by both spawn paths. */
export const creatureAssets = Object.fromEntries(roster.map(id => {
	const { file, move } = creatures[id];
	return [id, animated(file, move)] as const;
}));

export type CreatureModel = AssetIds<ReturnType<typeof animated>>;

/**
 * Spawning and the HUD share the IDs assigned by this world's asset manager.
 * Both run on main. Workers get the selected IDs through Mesh and Animation.
 */
export const CreatureModels = resource((): CreatureModel[] => [], { mainThreadOnly: true });
