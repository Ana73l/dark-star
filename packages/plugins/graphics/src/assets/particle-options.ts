import { assert } from '@dark-star/ecs';

import type { Vector3 } from '../geometry/transform';

import type { SpriteClipType } from './clips';
import type { ModelDescriptor } from './files';
import type { Color } from './material';
import type { MeshDescriptor } from './mesh';
import {
	finite,
	positive,
	type ParticleColorRange,
	type ParticleCurve,
	type ParticleGradient,
	type ParticleRange
} from './particle-values';
import type { SpriteDescriptor } from './sprite';

/**
 * Choose how a particle contributes to the color already in the frame.
 *
 * @remarks
 * Alpha uses source-over blending, so overlapping smoke depends on draw order. Additive
 * accumulates light from sparks and glows. Only alpha layers can request camera-depth sorting.
 */
export const ParticleBlend = { Alpha: 0, Additive: 1 } as const;
export type ParticleBlend = (typeof ParticleBlend)[keyof typeof ParticleBlend];

/**
 * Choose how each camera orders 3D particles within a single layer.
 *
 * @remarks
 * Submission draws records in page order. BackToFront orders particle centers by view depth
 * across visible pages of the same world-space layer. Each local emitter sorts independently
 * because its particles share the owner's transform. The 2D pass keeps submission order.
 */
export const ParticleSort = { Submission: 0, BackToFront: 1 } as const;
export type ParticleSort = (typeof ParticleSort)[keyof typeof ParticleSort];

/**
 * Choose the coordinate space in which particles move after birth.
 *
 * @remarks
 * `World` applies the source transform at birth and leaves the particle on its own trajectory.
 * `Local` applies the owner's current transform at draw time, so moving or rotating the owner
 * also moves live particles. Event bursts have a fixed origin.
 */
export const ParticleSpace = { World: 0, Local: 1 } as const;
export type ParticleSpace = (typeof ParticleSpace)[keyof typeof ParticleSpace];

/**
 * Identifies how a layer samples starting positions and launch directions.
 *
 * @remarks
 * The default point emits from the origin. Use {@link particleSphere}, {@link particleBox},
 * {@link particleDisk} or {@link particleCone} to specify dimensions in the source's local
 * frame.
 */
export const ParticleShape = { Point: 0, Sphere: 1, Box: 2, Disk: 3, Cone: 4 } as const;
export type ParticleShape = (typeof ParticleShape)[keyof typeof ParticleShape];

/**
 * Choose the orientation of a sprite or sprite-sheet frame.
 *
 * @remarks
 * `Camera` preserves its authored angle. `Velocity` turns its local positive Y axis toward the
 * projected motion in each view. The authored angle still applies when the projected velocity
 * vanishes.
 */
export const ParticleAlignment = { Camera: 0, Velocity: 1 } as const;
export type ParticleAlignment = (typeof ParticleAlignment)[keyof typeof ParticleAlignment];

/**
 * Dimensions and distribution of an emission shape in the emitter's local frame.
 *
 * @remarks
 * The shape factories validate their arguments and return an immutable value that several
 * layers can share.
 */
export interface ParticleVolume {
	/** Selects the interpretation of the three dimensions. */
	readonly kind: ParticleShape;

	/** Box width, radial extent, or cone half-angle in radians. */
	readonly x: number;

	/** Full height of a box. Other shapes store zero. */
	readonly y: number;

	/** Full depth of a box. A zero depth gives a rectangle. */
	readonly z: number;
}

const volume = (kind: ParticleShape, x = 0, y = 0, z = 0): ParticleVolume =>
	Object.freeze({ kind, x, y, z });

/**
 * Sample positions uniformly throughout a sphere centered on the source.
 *
 * @remarks
 * A particle's speed points radially outward. In 2D the distribution becomes a disk in the XY
 * plane.
 *
 * @param radius - Positive radius in scene units.
 */
export const particleSphere = (radius: number): ParticleVolume =>
	volume(ParticleShape.Sphere, positive(radius));

/**
 * Sample positions uniformly inside a box centered on the source.
 *
 * @remarks
 * Supply full side lengths in scene units. Omit depth for a rectangle in the local XY plane. A
 * 2D emitter always discards the depth coordinate.
 */
export const particleBox = (width: number, height: number, depth = 0): ParticleVolume => {
	assert(finite(depth) >= 0, 'Expected nonnegative box depth');

	return volume(ParticleShape.Box, positive(width), positive(height), depth);
};

/**
 * Sample positions uniformly by area on a disk in the local XY plane.
 *
 * @remarks
 * The launch direction points away from the center. In a 3D scene, rotate the emitter to
 * orient the disk.
 *
 * @param radius - Positive radius in scene units.
 */
export const particleDisk = (radius: number): ParticleVolume =>
	volume(ParticleShape.Disk, positive(radius));

/**
 * Emit from the source along directions around its positive Y axis.
 *
 * @remarks
 * A 3D layer samples the solid angle of the cone. A 2D layer samples the corresponding fan in
 * the XY plane. Set the half-angle to zero for a straight stream.
 *
 * @param halfAngle - Angle from the centerline to the edge in radians, from zero to π.
 */
export const particleCone = (halfAngle: number): ParticleVolume => {
	assert(finite(halfAngle) >= 0 && halfAngle <= Math.PI, 'Invalid particle cone angle');

	return volume(ParticleShape.Cone, halfAngle);
};

/**
 * Describe the connected strip left behind by a moving 2D or 3D emitter.
 *
 * @remarks
 * Each camera expands the same world-space path into a facing strip. The sprite's horizontal
 * axis follows normalized age from head to tail, and its vertical axis spans the width. Each
 * segment occupies one slot in the world's particle budget.
 */
export interface RibbonOptions {
	/** Image or atlas frame sampled along the entire trail. */
	readonly sprite: SpriteDescriptor;

	/** Seconds a point remains visible after the emitter passes it. */
	readonly lifetime: number;

	/** Full width in scene units, or a curve from the head to the tail. Defaults to one. */
	readonly width?: number | ParticleCurve;

	/**
	 * Distance between saved points at unit emission rate. Defaults to 0.1 scene
	 * units. Smaller values preserve tighter bends at the cost of more segments.
	 * The leading edge follows the emitter even between samples.
	 */
	readonly minDistance?: number;

	/** Tint the strip uniformly or change its color with the age of each point. */
	readonly color?: Color | ParticleGradient;

	/** Opacity in [0, 1] over the lifetime of each point. */
	readonly opacity?: number | ParticleCurve;

	/** Defaults to source-over alpha blending. */
	readonly blend?: ParticleBlend;

	/** Fade into opaque geometry over this distance in 3D camera space. */
	readonly softDistance?: number;

	/** Apply the active 3D camera's fog to the strip. */
	readonly fog?: boolean;

	/** Modulate the strip by the active directional shadow map in 3D. */
	readonly receiveShadows?: boolean;
}

/**
 * Forces applied throughout a particle's lifetime in simulation space.
 *
 * @remarks
 * Constant acceleration alone lets the renderer evaluate motion directly from age. Drag,
 * turbulence or an attractor require the previous position or velocity, so the renderer
 * integrates those layers once per tick across all cameras.
 */
export interface ParticleForces {
	/** Linear damping coefficient per second. Zero preserves speed. */
	readonly drag?: number;

	/** Spatially varying acceleration. Frequency and speed are radians per unit and per second. */
	readonly turbulence?: {
		/** Peak acceleration on each axis in scene units per second squared. */
		readonly strength: number;

		/** Spatial frequency in radians per scene unit. */
		readonly frequency: number;

		/** Phase advance in radians per second. */
		readonly speed: number;
	};

	/** Attract or repel particles relative to a point in simulation space. */
	readonly attractor?: {
		/** Center of attraction in the simulation coordinate space. */
		readonly position: Vector3;

		/** Positive values attract particles and negative values repel them. */
		readonly strength: number;

		/** Positive distance that bounds the acceleration near the center. */
		readonly softening: number;
	};
}

/**
 * Appearance and motion of a continuous, distance or burst layer.
 *
 * @remarks
 * Supply exactly one visual. A sprite or sprite-sheet clip faces the camera. A mesh or
 * imported model uses its rest pose, vertex colors and base color texture. Mesh particles
 * receive no surface lighting.
 */
export type ParticleOptions = ParticleMotion &
	(
		| { readonly sprite: SpriteDescriptor; readonly clip?: never; readonly mesh?: never }
		| {
				readonly clip: ReturnType<typeof SpriteClipType>;
				readonly sprite?: never;
				readonly mesh?: never;
		  }
		| {
				readonly mesh: MeshDescriptor | ModelDescriptor;
				readonly sprite?: never;
				readonly clip?: never;
		  }
	);

/**
 * Controls when a layer emits particles and how each particle moves and changes appearance.
 *
 * @remarks
 * A number stays constant, a range selects a value at birth and a curve varies a property
 * over normalized age. The same curve can drive particles with different lifetimes.
 */
export interface ParticleMotion extends ParticleForces {
	/** Seconds from birth until the particle expires. */
	readonly lifetime: number | ParticleRange;

	/** Initial position distribution. Defaults to a point. */
	readonly shape?: ParticleVolume;

	/** Velocity along the sampled direction in units per second. */
	readonly speed?: number | ParticleRange;

	/** Additional local velocity per axis, sampled independently at birth. */
	readonly velocity?: {
		readonly x?: number | ParticleRange;
		readonly y?: number | ParticleRange;
		readonly z?: number | ParticleRange;
	};

	/** Constant acceleration in simulation space, in units per second squared. */
	readonly acceleration?: Vector3;

	/** Initial angle in radians about the image normal or mesh Z axis. */
	readonly rotation?: number | ParticleRange;

	/** Rotation rate in radians per second. */
	readonly angularVelocity?: number | ParticleRange;

	/** Sprite width in scene units or mesh scale, optionally varied over the lifetime. */
	readonly size?: number | ParticleCurve | ParticleRange;

	/** Independent nonnegative multiplier sampled once for the entire size curve. */
	readonly sizeScale?: number | ParticleRange;

	/** Orient the long axis along motion. Defaults to the authored camera-facing angle. */
	readonly alignment?: ParticleAlignment;

	/** Seconds of projected motion to add to a sprite's length. Zero disables stretching. */
	readonly stretch?: number;

	/** Multiplier in [0, 1] applied to sprite, layer and emitter alpha. */
	readonly opacity?: number | ParticleCurve;

	/**
	 * Use a constant color, a `colorRange()` sampled once at birth or a
	 * `gradient()` evaluated over normalized lifetime. All multiply the
	 * emitter tint and the color of the selected visual.
	 */
	readonly color?: Color | ParticleColorRange | ParticleGradient;

	/** Seconds from the start of each cycle until this layer can emit. Defaults to zero. */
	readonly delay?: number;

	/** Length of a time or distance emission window, in seconds. Defaults to the remaining cycle. */
	readonly duration?: number;

	/**
	 * Fade intersections with opaque surfaces across this many scene units
	 * of camera depth. Zero (the default) keeps the ordinary depth test.
	 * This setting applies to 3D particles only.
	 */
	readonly softDistance?: number;

	/** Apply the active camera's atmospheric and local fog to the 3D layer. Defaults to false. */
	readonly fog?: boolean;

	/** Attenuate 3D particle color by the camera's directional shadow map when available. */
	readonly receiveShadows?: boolean;

	/**
	 * Optional camera-depth ordering for 3D alpha particles. WebGPU sorts
	 * indices into shared particle storage. WebGL2 orders records on the CPU
	 * and uploads the visible sequence for each camera. Both backends advance
	 * motion once per tick. Additive layers require submission order and 2D
	 * layers retain painter order.
	 */
	readonly sort?: ParticleSort;

	/** Defaults to source-over alpha blending. */
	readonly blend?: ParticleBlend;

	/** Defaults to world space. A burst event has a fixed origin in either space. */
	readonly space?: ParticleSpace;
}

/**
 * @internal
 *
 * Copy a structurally supplied shape through the same checks as the public factories.
 * Omitting the shape places every particle at the emitter's origin.
 */
export const normalizeShape = (shape?: ParticleVolume): ParticleVolume => {
	switch (shape?.kind) {
		case undefined:
		case ParticleShape.Point:
			return volume(ParticleShape.Point);
		case ParticleShape.Box:
			return particleBox(shape.x, shape.y, shape.z);
		case ParticleShape.Disk:
			return particleDisk(shape.x);
		case ParticleShape.Sphere:
			return particleSphere(shape.x);
		case ParticleShape.Cone:
			return particleCone(shape.x);
		default:
			assert(false, 'Invalid particle shape');
	}
};
