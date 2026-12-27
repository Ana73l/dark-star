/**
 * @packageDocumentation
 *
 * Browser keyboard and mouse plugins for a Dark Star ECS world.
 * Each device plugin registers a resource, an event stream, a startup system
 * that attaches listeners, and a publisher in `InputPhase` under `PreTick`.
 */
export {
	BrowserInput, BrowserKeyboard, BrowserMouse, InputPhase,
	attachKeyboard, attachMouse, publishKeyboard, publishMouse
} from './index';
export type { BrowserInputOptions } from './index';
