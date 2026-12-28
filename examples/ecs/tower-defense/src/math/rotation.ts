import type { ComponentData } from '@dark-star/ecs';
import type { Rotation3 } from '@dark-star/transforms3';

/**
 * Point a model's local +Z axis along the road or the turret's line of fire.
 * Positive pitch raises the nose toward +Y before yaw turns it around world +Y.
 *
 * Path construction keeps one rotation per segment. Towers pass an existing
 * component view or system-local value so aiming can reuse the same storage.
 */
export const rotationFromAngles = (
	yaw: number,
	pitch: number,
	out: ComponentData<typeof Rotation3> = { x: 0, y: 0, z: 0, w: 1 }
): ComponentData<typeof Rotation3> => {
	const sinYaw = Math.sin(yaw / 2);
	const cosYaw = Math.cos(yaw / 2);
	const sinPitch = Math.sin(pitch / 2);
	const cosPitch = Math.cos(pitch / 2);

	out.x = -cosYaw * sinPitch;
	out.y = sinYaw * cosPitch;
	out.z = sinYaw * sinPitch;
	out.w = cosYaw * cosPitch;

	return out;
};
