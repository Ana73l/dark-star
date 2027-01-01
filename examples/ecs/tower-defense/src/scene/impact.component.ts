import { component, float32 } from '@dark-star/ecs';

/**
 * One camera-facing particle from a cannon hit. The remaining seconds and
 * original duration drive scale and opacity independently of the frame rate.
 * The sine and cosine of the half-angle preserve the particle's random roll
 * when the camera turns, without repeating trigonometry each frame.
 */
export const Impact = component({
	seconds: float32,
	duration: float32,
	startSize: float32,
	endSize: float32,
	fadeIn: float32,
	sinHalfRoll: float32,
	cosHalfRoll: float32
});
