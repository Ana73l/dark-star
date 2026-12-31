# @dark-star/input

Browser keyboard, mouse, touch and pen input for [`@dark-star/ecs`](https://github.com/Ana73l/dark-star). Gameplay systems on the main thread and ECS workers read the same input snapshot each tick. Use the event streams when the order of individual presses, movements and releases matters.

## Install

Add the plugin to a project that already uses `@dark-star/ecs`.

```sh
npm install @dark-star/input
```

```sh
pnpm add @dark-star/input
```

## Usage

`BrowserInput()` installs all four devices. Systems in the default `Tick` phase read the current input even if they register before the plugin. To install devices individually, use `BrowserKeyboard()`, `BrowserMouse()`, `BrowserTouch()` or `BrowserPen()`.

```js
import { createWorld, read, system } from '@dark-star/ecs';
import { BrowserInput, Keyboard, KeyboardKey, Mouse, MouseButton } from '@dark-star/input';

const inspectInput = system([read(Keyboard), read(Mouse)], (keyboard, mouse) => {
	if (keyboard.pressed(KeyboardKey.Space)) {
		console.log('Space pressed');
	}
	if (mouse.pressed(MouseButton.Primary)) {
		console.log('Pointer position this tick', mouse.x, mouse.y);
	}
});

const world = await createWorld()
	.addPlugin(BrowserInput())
	.registerSystem(inspectInput)
	.build();
```

Call `world.tick(deltaSeconds)` from your browser's frame loop. For a multithreaded world, put the builder configuration in the shared bootstrap used by the main world and its workers.

### Choose an input target

The factories listen on `window` by default. Pass an HTML element or a CSS selector to collect input on a specific surface.

```js
const world = await createWorld()
	.addPlugin(BrowserInput({ target: '#game' }))
	.registerSystem(inspectInput)
	.build();
```

The selector must match an HTML element when the main world builds. Make the surface focusable, for example with `tabindex="0"`, to receive keyboard input when it or one of its descendants has focus. Mouse drags that begin on the surface stay captured when they leave it, and wheel events on the surface cancel native scrolling. Coordinates remain in viewport CSS pixels.

Each device plugin accepts the same `target` option. In a shared bootstrap, you can pass an element as an argument when building the main world. Workers call the bootstrap without arguments and read the published snapshot. [Plugin factories](https://ana73l.github.io/dark-star/guides/ecs/plugins/#plugin-factories)

For a game that handles its own panning and zooming, set `touch-action: none` on the game surface in CSS. The plugin leaves the page's touch behavior to the application.

### Migrating mouse-only games

`BrowserMouse()` now reads mouse pointers and wheel events. Taps and pen strokes no longer trigger mouse actions through browser-generated mouse events. Register the corresponding device plugins and bind their input to game actions.

## Resources

Pass `KeyboardKey` values to `Keyboard` and `MouseButton` values to `Mouse`. `KeyboardKey` covers physical key positions, including international keys, and function keys through F24. See the [W3C key code catalogue](https://www.w3.org/TR/2025/REC-uievents-code-20250422/).

| Resource | Reads | Meaning |
| --- | --- | --- |
| `Keyboard`, `Mouse`, `Pen` | `held(keyOrButton)` | The key or button was down at publication. |
| `Keyboard`, `Mouse`, `Pen` | `pressed(keyOrButton)` | At least one press occurred since the previous publication. |
| `Keyboard`, `Mouse`, `Pen` | `released(keyOrButton)` | At least one release occurred since the previous publication. |
| `Mouse`, `Pen` | `x`, `y` | Latest pointer position in viewport CSS pixels. |
| `Mouse` | `deltaX`, `deltaY` | Sum of reported mouse movement since the previous publication. |
| `Mouse` | `wheelX`, `wheelY` | Accumulated wheel deltas in pixels. Line-mode scroll uses 16 pixels per line, and page-mode scroll uses the viewport dimensions. |

A quick tap can report both `pressed()` and `released()` in the same tick. Held state and position carry across ticks, and transition flags and deltas report input for the current tick. Losing window focus releases held keys and buttons. Moving focus outside a keyboard target releases its held keys.

### Touch and pen

Use `touch.count` and `touch.at(index)` to read active fingers. Track a finger across ticks with `touch.get(id)`, since indices can change when a finger lifts. The pen exposes the same button methods as the mouse with `PenButton.Tip`, `PenButton.Barrel` and `PenButton.Eraser`.

```js
import { read, system } from '@dark-star/ecs';
import { Pen, PenButton, Touch } from '@dark-star/input';

const inspectPointers = system([read(Touch), read(Pen)], (touch, pen) => {
	const count = touch.count;
	for (let index = 0; index < count; index++) {
		const finger = touch.at(index);
		if (finger.pressed) {
			console.log('New contact', finger.id, finger.startX, finger.startY);
		}
	}

	if (pen.held(PenButton.Tip)) {
		console.log('Stroke', pen.x, pen.y, pen.pressure);
	}
});
```

Each contact exposes `id`, `pressed`, `x`, `y`, `startX`, `startY`, `deltaX`, `deltaY` and `startTime`. Contact views are reused, so save the ID or copy values before the next tick. The primary pen reports `x`, `y`, `deltaX`, `deltaY`, `hovering`, `pressure`, `tiltX` and `tiltY`.

## Events

Use `read(KeyboardInputEvent)` for individual key transitions and `read(MouseInputEvent)` for button transitions, movement, scroll, target leaves, and cancellations. Each stream contains the records for the current tick in capture order. The `timestamp` field holds the browser event time in milliseconds, and `sequence` orders records across all devices within a world. Losing window focus emits a keyboard release for each held key.

A finger can touch down and lift between ticks, leaving `touch.count` at zero. Read `TouchInputEvent` for both edges. `TouchEventKind` distinguishes `Pressed`, `Moved`, `Released` and `Canceled`. Read `PenInputEvent` for pressure and tilt at each sample. `PenEventKind` also includes `LeftTarget`. A cancellation ends the interaction without completing a tap or stroke.

When a pen button changes during movement, the stream reports the button change first and then one `Moved` sample. After `Canceled`, the pen can still move across the surface. Wait for a new tip or eraser press before drawing again.

Mouse, touch and pen events include the modifier keys held when each event arrived. Import `hasModifier` and `InputModifier`, then use `hasModifier(modifiers[row], InputModifier.Shift)` when iterating the event columns. The other flags are `Control`, `Alt`, and `Meta`. This also works with `BrowserMouse()` alone. Cancellation records carry zero modifiers.

`MouseEventKind.LeftTarget` records a mouse `pointerleave` from the configured element. It carries viewport coordinates and modifiers, with zero movement deltas. Use it to clear hover or stop edge scrolling. During a captured drag, the browser can defer the leave event until capture ends.

`MouseEventKind.Released` reports a button going up even when another button remains down. `MouseEventKind.Canceled` reports a mouse `pointercancel`, unexpected capture loss, or window blur. A cancellation produces one record for the device and clears every held button in the snapshot. Use `Canceled` to discard pending clicks and stop dragging or edge scrolling.

## Systems

- `attachKeyboard(target)`, `attachMouse(target)`, `attachTouch(target)` and `attachPen(target)` create the listener systems the plugins register in `Startup`.
- `publishKeyboard` writes the `Keyboard` snapshot and the `KeyboardInputEvent` stream.
- `publishMouse` writes the `Mouse` snapshot and the `MouseInputEvent` stream.
- `publishTouch` writes the active `Touch` contacts and the `TouchInputEvent` stream.
- `publishPen` writes the primary `Pen` snapshot and the `PenInputEvent` stream.

The plugins attach listeners when the main world builds and remove them on disposal. All publishers run on the main thread in `InputPhase`, a child of `PreTick`. Events that arrive after publication enter the next tick's snapshot.

For input mapping within `PreTick`, import `InputPhase` from `@dark-star/input` and register the mapping systems in `phase(PreTick).after(InputPhase)`. To depend on a single publisher, chain `.after(publishTouch)` or the corresponding publisher on the reader.

See the [plugin documentation](https://ana73l.github.io/dark-star/plugins/input/) for resource methods and system access.

## License

[Apache-2.0](./LICENSE)
