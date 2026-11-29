import { component, float32, tag, uint64 } from '@dark-star/ecs';

export const Armor = component({
	value: float32
});

export const Damage = component({
	value: float32
});

export const Enemy = tag();

export const FireCooldown = component({
	remaining: float32
});

export const FireRate = component({
	shotsPerSecond: float32
});

export const Health = component({
	current: float32,
	max: float32
});

export const Range = component({
	value: float32
});

export const Target = component({
	entity: uint64
});

export const Turret = component({
	homeYaw: float32,
	yaw: float32,
	pitch: float32,
	travel: float32
});
