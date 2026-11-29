import { component, singleton, uint16, uint32 } from '@dark-star/ecs';

export const Gold = singleton({
	value: uint32
});

export const Reward = component({
	value: uint16
});
