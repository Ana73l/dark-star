import { createMemo, type Accessor } from 'solid-js';
import { useComponent, useSingleton } from '@dark-star/solid';

import { BuildResult } from '../../building/build-result.component';
import { SelectedTower } from '../../building/selected-tower.component';
import { TowerLevel } from '../../building/tower-level.component';
import { TOWER_LEVELS } from '../../building/tower-levels';

/**
 * Follow the selected turret by ID. The inspector and upgrade command share the
 * same rank and next level, including when a tower is removed or reaches its limit.
 */
export const useTowerSelection = (playing: Accessor<boolean>) => {
	const build = useSingleton(BuildResult);
	const id = useSingleton(SelectedTower, selection => selection.id);
	const rank = useComponent(id, TowerLevel, level => level.rank);
	const placing = createMemo(() => !!build()?.mode && playing());
	const next = createMemo(() => {
		const level = rank();
		return level === undefined ? undefined : TOWER_LEVELS[level + 1];
	});

	return { id, rank, next, placing, status: () => build()?.status };
};

export type TowerSelection = ReturnType<typeof useTowerSelection>;
