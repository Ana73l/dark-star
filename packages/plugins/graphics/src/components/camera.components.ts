import { component, f32, i32, tag, u8, u64 } from '@dark-star/ecs';

/**
 * Selects a camera entity for presentation.
 *
 * Combine with a camera projection and the corresponding transform.
 */
export const ActiveCamera = tag().meta({
	displayName: 'Active Camera',
	name: '@dark-star/graphics/ActiveCamera',
	description: 'Marks an entity as a camera selected for presentation.'
});

/** World axis used as vertical by the 3D camera controllers. */
export const CameraUp = {
	/** Y is vertical. At zero yaw and pitch the camera looks along negative Z. */
	Y: 0,
	/** Z is vertical. At zero yaw and pitch the camera looks along negative X. */
	Z: 1
} as const;
export type CameraUp = (typeof CameraUp)[keyof typeof CameraUp];

/**
 * Places a camera at a fixed distance from a world-space target.
 *
 * @remarks
 * Pan by moving `targetX`, `targetY` and `targetZ`. The nonnegative `distance`
 * is measured in world units. Positive `yaw` rotates around the selected
 * {@link CameraUp} axis by the right-hand rule. Positive `pitch` raises the
 * camera above the target. Both angles are in radians.
 *
 * Pair with {@link ActiveCamera}, a 3D projection, Position3 and Rotation3.
 * The controller writes both transforms each tick. Add {@link FollowCamera3}
 * to track a moving entity, or omit it to control the target directly.
 */
export const OrbitCamera3 = component({
	targetX: f32,
	targetY: f32,
	targetZ: f32,
	yaw: f32,
	pitch: f32,
	distance: f32,
	upAxis: u8
}).meta({
	displayName: '3D Orbit Camera',
	name: '@dark-star/graphics/OrbitCamera3',
	description: 'Orbits a world-space target at a given distance, yaw and pitch.'
});

/**
 * Sets an {@link OrbitCamera3} target from another entity's Position3.
 *
 * @remarks
 * Store the full entity ID in `target`. The offsets are in world units and
 * stay aligned with the world axes as the target turns. If the entity no
 * longer exists or loses Position3, the orbit keeps its last target point.
 */
export const FollowCamera3 = component({
	target: u64,
	offsetX: f32,
	offsetY: f32,
	offsetZ: f32
}).meta({
	displayName: '3D Follow Camera',
	name: '@dark-star/graphics/FollowCamera3',
	description: 'Tracks an entity with a world-space offset for an orbit camera.'
});

/**
 * Steers a free camera using absolute angles and camera-local speeds.
 *
 * @remarks
 * Set `yaw` around the {@link CameraUp} axis and `pitch` above the horizon,
 * both in radians. The signed `right`, `up` and `forward` speeds are measured
 * in world units per second along the rotated camera axes. Set a speed to
 * zero to stop moving along that axis. Position3 supplies the starting point.
 *
 * Pair with {@link ActiveCamera}, a 3D projection, Position3 and Rotation3.
 * Choose one controller per camera. {@link OrbitCamera3} takes precedence
 * if both are present.
 */
export const FlyCamera3 = component({
	yaw: f32,
	pitch: f32,
	right: f32,
	up: f32,
	forward: f32,
	upAxis: u8
}).meta({
	displayName: '3D Fly Camera',
	name: '@dark-star/graphics/FlyCamera3',
	description: 'Steers a camera with yaw, pitch and local movement speeds.'
});

/**
 * Defines a camera's rectangle and draw order on its output surface.
 *
 * @remarks
 * The `x` and `y` fields locate the rectangle's top-left corner as fractions of the
 * output width and height. The `width` and `height` fields are positive fractions of
 * those same dimensions. For example, `x = 0.5`, `y = 0`, `width = 0.5`, and `height = 1`
 * select the right half of the output.
 *
 * The `order` field is a signed integer. Cameras with lower values draw first on the
 * same output, so higher values can appear on top where viewports overlap. The default
 * viewport for a camera without this component covers the entire output at order `0`.
 * Pair with {@link ActiveCamera} and the camera's projection and transform.
 */
export const CameraViewport = component({
	x: f32,
	y: f32,
	width: f32,
	height: f32,
	order: i32
}).meta({
	displayName: 'Camera Viewport',
	name: '@dark-star/graphics/CameraViewport',
	description: 'Stores a camera viewport in normalized output coordinates and its draw order.'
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
	name: '@dark-star/graphics/OrthographicCamera2',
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
	name: '@dark-star/graphics/PerspectiveCamera3',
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
	name: '@dark-star/graphics/OrthographicCamera3',
	description: 'Stores a vertical orthographic span and 3D clipping distances.'
});
