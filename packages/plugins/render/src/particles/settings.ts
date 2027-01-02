import { bool, f32, singleton, u32, type ComponentData } from '@dark-star/ecs';

/**
 * Controls particle simulation and emission for every camera in a world.
 *
 * @remarks
 * Render registers this singleton with {@link defaultParticleSettings}. Disabling particles
 * clears live effects. Pausing keeps the current particles visible and freezes their clock.
 * Both settings discard incoming burst events, so enabling or resuming emission cannot replay
 * old requests.
 */
export const ParticleSettings = singleton({
	/** Clear live particles and pending bursts when set to `false`. */
	enabled: bool,

	/** Freeze simulation time without clearing existing particles or trails. */
	paused: bool,

	/**
	 * Shared slot budget for 2D and 3D particles, including ribbon segments.
	 * Lowering the budget suppresses new births until enough slots expire.
	 */
	maxParticles: u32,

	/** Scale new emission and trail density. Zero lets existing effects finish. */
	emissionScale: f32
}).meta({
	name: '@dark-star/render/ParticleSettings',
	displayName: 'Particle Settings',
	description: 'Controls emission density and the live particle budget for the world.'
});

/**
 * Initial settings for a world with active particles at their authored emission rates.
 *
 * @remarks
 * The maximum particle count limits occupied slots across all layers. Buffers grow on demand,
 * so the default budget does not reserve storage for a million particles at startup.
 */
export const defaultParticleSettings: Readonly<ComponentData<typeof ParticleSettings>> =
	Object.freeze({
		enabled: true,
		paused: false,
		maxParticles: 1_000_000,
		emissionScale: 1
	});
