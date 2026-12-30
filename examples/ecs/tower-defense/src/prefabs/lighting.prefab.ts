import { prefab } from '@dark-star/ecs';
import { AmbientLight3, DirectionalLight3, Environment3, Light3, LightShadow3 } from '@dark-star/graphics';
import { Rotation3 } from '@dark-star/transforms3';

import { rotationFromAngles } from '../math/rotation';

/** Cool fill keeps the shaded sides of the creatures readable against the road. */
export const DaylightPrefab = prefab()
	.with(Environment3, { weight: 1 })
	.with(AmbientLight3)
	.with(Light3, { r: 0.88, g: 0.93, b: 1, intensity: 1.15 });

/** Warm directional light gives the imported models a common light direction. */
export const SunPrefab = prefab()
	.with(DirectionalLight3)
	.with(Light3, { r: 1, g: 0.94, b: 0.84, intensity: 4 })
	.with(Rotation3, rotationFromAngles(0.82, 0.9))
	.with(LightShadow3, { depthBias: 0.00025, normalBias: 0.15 });
