export type Quaternion = { x: number; y: number; z: number; w: number };

/** Pitch the model's local +Z nose toward +Y, then turn around world +Y. */
export const rotationFromAngles = (
	yaw: number, pitch: number, out: Quaternion = { x: 0, y: 0, z: 0, w: 1 }
): Quaternion => {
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
