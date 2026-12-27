/**
 * @packageDocumentation
 *
 * Browser keyboard and mouse snapshots, event streams, and publishers for Dark Star ECS.
 */
export { BrowserInput } from './browser-input.plugin';
export type { BrowserInputOptions } from './browser-input-options';
export { InputEventSequence } from './input-event-sequence.resource';
export { hasModifier, InputModifier } from './input-modifier';
export { InputPhase } from './input.phase';
export { attachKeyboard } from './keyboard/attach-keyboard.system';
export { BrowserKeyboard } from './keyboard/browser-keyboard.plugin';
export { KeyboardEventKind, KeyboardInputEvent } from './keyboard/keyboard-input.event';
export { KeyboardKey } from './keyboard/keyboard-key';
export { Keyboard } from './keyboard/keyboard.resource';
export { publishKeyboard } from './keyboard/publish-keyboard.system';
export { attachMouse } from './mouse/attach-mouse.system';
export { BrowserMouse } from './mouse/browser-mouse.plugin';
export { MouseButton } from './mouse/mouse-button';
export { MouseEventKind, MouseInputEvent } from './mouse/mouse-input.event';
export { Mouse } from './mouse/mouse.resource';
export { publishMouse } from './mouse/publish-mouse.system';
