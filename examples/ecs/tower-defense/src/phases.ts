import { PostTick, PreTick, phase } from '@dark-star/ecs';
import { InputPhase } from '@dark-star/input';
import { RenderPhase } from '@dark-star/render';
import { SpatialPhase } from '@dark-star/spatial';

/** Process mouse, touch and HUD input, then resolve pause, selection and building before gameplay. */
export const ControlsPhase = phase(PreTick)
	.after(InputPhase);

/** Targeting and hit tests read the enemy index published after movement. */
export const CombatPhase = phase()
	.after(SpatialPhase);

/** Publish queued gameplay changes before presentation reads the world. */
export const SceneCommitPhase = phase(PostTick);

/** Frame the camera and refresh the HUD and overlays before instance extraction. */
export const ScenePhase = phase(PostTick)
	.after(SceneCommitPhase)
	.before(RenderPhase);
