import { query } from '@dark-star/ecs';
import { useCount, useSingleton } from '@dark-star/solid';

import { Enemy } from '../../combat/enemy.tag';
import { BaseHealth } from '../../core/base-health.component';
import { Gold } from '../../economy/gold.component';
import { Coin, EnemyIcon, HealthIcon } from '../emblems';

const enemies = query().with(Enemy);

/** Count the formation without copying enemy IDs or creating a DOM node for every monster. */
export const ResourceCounters = () => {
	const count = useCount(enemies);
	const gold = useSingleton(Gold, row => row.value.toLocaleString());
	const health = useSingleton(BaseHealth, row => row.current.toLocaleString());

	return (
		<div class="resources">
			<span title="Gold" aria-label="Gold">
				<Coin /><b id="gold">{gold()}</b>
			</span>
			<span title="Stronghold health" aria-label="Stronghold health">
				<HealthIcon /><b id="integrity">{health()}</b>
			</span>
			<span title="Enemies on the field" aria-label="Enemies on the field">
				<EnemyIcon /><b>{count().toLocaleString()}</b>
			</span>
		</div>
	);
};
