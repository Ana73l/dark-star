import { system, write } from '@dark-star/ecs';

import { applyDamage } from '../combat/apply-damage.system';
import { EnemyKilled } from '../combat/enemy-killed.event';

import { Gold } from './gold.component';

export const grantReward = system([write(Gold), write(EnemyKilled)], (gold, killed) => {
	if (killed.count === 0) {
		return;
	}
	let reward = 0;
	killed.each((event) => {
		reward += event.reward;
	});
	gold.value += reward;
	killed.clear();
})
	.after(applyDamage)
	.forceOnMainThread();
