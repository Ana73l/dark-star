import { prefab } from '@dark-star/ecs';
import { Mesh } from '@dark-star/graphics';
import { Position3 } from '@dark-star/transforms3';

import { BuildPad } from '../building/build-pad.tag';

/** Each available pad has its own entity ID so a purchase can consume it exactly once. */
export const BuildPadPrefab = prefab()
	.with(Position3)
	.with(Mesh)
	.with(BuildPad);

export const padFields = [Position3, Mesh] as const;
