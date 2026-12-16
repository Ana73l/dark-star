import { component, f32, tag } from '@dark-star/ecs';

/**
 * Selects a camera entity for presentation.
 *
 * Combine with a camera projection and the corresponding transform.
 */
export const ActiveCamera = tag().meta({
	displayName: 'Active Camera',
	name: '@dark-star/render-components/ActiveCamera',
	description: 'Marks an entity as a camera selected for presentation.'
});

/**
 * Defines an orthographic projection for a 2D camera.
 *
 * @remarks
 * The `height` field is the positive vertical span of the view in world units. The viewport
 * aspect ratio determines the horizontal span. The entity's 2D transform sets the view's
 * position and orientation.
 */
export const OrthographicCamera2 = component({ height: f32 }).meta({
	displayName: '2D Orthographic Camera',
	name: '@dark-star/render-components/OrthographicCamera2',
	description: 'Stores the vertical world-space span of a 2D orthographic view.'
});

/**
 * Defines a perspective projection for a 3D camera.
 *
 * @remarks
 * The `fovY` field is the vertical field of view in radians, between `0` and `Math.PI`.
 * The viewport aspect ratio determines the horizontal field of view. The `near` and `far`
 * fields are clipping distances along the camera's forward axis in world units. Use
 * `0 < near < far`. The entity's 3D position and rotation define the view transform.
 */
export const PerspectiveCamera3 = component({ fovY: f32, near: f32, far: f32 }).meta({
	displayName: '3D Perspective Camera',
	name: '@dark-star/render-components/PerspectiveCamera3',
	description: 'Stores a vertical perspective field of view and 3D clipping distances.'
});

/**
 * Defines an orthographic projection for a 3D camera.
 *
 * @remarks
 * The `height` field is the positive vertical span in world units. The viewport aspect
 * ratio determines the horizontal span. The `near` and `far` fields bound visible depth
 * along the camera's forward axis, with `near < far`. Apparent size stays constant with
 * depth, which is useful for minimaps and isometric views.
 */
export const OrthographicCamera3 = component({ height: f32, near: f32, far: f32 }).meta({
	displayName: '3D Orthographic Camera',
	name: '@dark-star/render-components/OrthographicCamera3',
	description: 'Stores a vertical orthographic span and 3D clipping distances.'
});
