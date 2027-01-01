import { bool, f32, singleton, u32, type ComponentData } from '@dark-star/ecs';

/**
 * Controls particle quality for every render view in one world.
 *
 * @remarks
 * Render registers this singleton. Disabling it clears live effects. Pausing
 * freezes simulation time and consumes new requests without emitting. An emission
 * scale of zero leaves existing particles alive and suppresses new births.
 * The budget limits occupied slots across 2D and 3D layers, shared by all
 * cameras. Lowering it suppresses new births until enough slots expire.
 */
export const ParticleSettings = singleton({
	enabled: bool,
	paused: bool,
	maxParticles: u32,
	emissionScale: f32
}).meta({
	name: '@dark-star/render/ParticleSettings',
	displayName: 'Particle Settings',
	description: 'Controls emission density and the live particle budget for the world.'
});

/** Default budget. Storage grows on demand, independently of this upper bound. */
export const defaultParticleSettings: Readonly<ComponentData<typeof ParticleSettings>> = Object.freeze({
	enabled: true,
	paused: false,
	maxParticles: 1_000_000,
	emissionScale: 1
});
