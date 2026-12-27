import { relationship } from '@dark-star/ecs';

export const ChildOf = relationship()
	.destroyWithTarget();
