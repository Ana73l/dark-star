import { PostTick, phase } from '@dark-star/ecs';

/**
 * Groups camera and animation updates, visibility, instance extraction and
 * drawing within {@link PostTick}.
 *
 * @remarks
 * The renderer observes conflicting writes from gameplay in `Tick`. Register
 * systems that need the updated camera pose in this phase and order them with
 * `.after(updateCameras).before(renderer.prepare)`. Entering the phase does
 * not commit queued entity changes.
 */
export const RenderPhase = phase(PostTick)
	.meta({
		name: '@dark-star/render/RenderPhase',
		displayName: 'Rendering',
		description: 'Updates cameras and animation, prepares visible instances and draws the scene.'
	});
