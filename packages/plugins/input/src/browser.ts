/**
 * @packageDocumentation
 *
 * Browser keyboard, mouse, touch and pen plugins for a Dark Star ECS world.
 * Each device plugin registers a resource, an event stream, a startup system
 * that attaches listeners, and a publisher in `InputPhase` under `PreTick`.
 */
export {
	BrowserInput, BrowserKeyboard, BrowserMouse, BrowserPen, BrowserTouch, InputPhase,
	attachKeyboard, attachMouse, attachPen, attachTouch,
	publishKeyboard, publishMouse, publishPen, publishTouch
} from './index';
export type { BrowserInputOptions } from './index';
