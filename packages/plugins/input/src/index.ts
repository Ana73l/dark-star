/**
 * @packageDocumentation
 *
 * Browser keyboard, mouse, touch and pen snapshots, event streams and publishers for Dark Star ECS.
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
export { attachPen } from './pen/attach-pen.system';
export { BrowserPen } from './pen/browser-pen.plugin';
export { PenButton } from './pen/pen-button';
export { PenEventKind, PenInputEvent } from './pen/pen-input.event';
export { Pen } from './pen/pen.resource';
export { publishPen } from './pen/publish-pen.system';
export { attachTouch } from './touch/attach-touch.system';
export { BrowserTouch } from './touch/browser-touch.plugin';
export { TouchEventKind, TouchInputEvent } from './touch/touch-input.event';
export { Touch, type TouchContact } from './touch/touch.resource';
export { publishTouch } from './touch/publish-touch.system';
