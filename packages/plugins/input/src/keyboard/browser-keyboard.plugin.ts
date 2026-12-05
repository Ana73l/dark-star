import { plugin, system, write } from '@dark-star/ecs';

import { Keyboard } from './keyboard.resource';

/**
 * Publishes the pending keyboard state to the current tick's snapshot.
 *
 * @remarks
 * Runs on the main thread, where the window listeners collect input.
 * The `write(Keyboard)` dependency orders publication before later systems
 * that declare `read(Keyboard)`. The resource skips copying on idle ticks
 * once the previous press and release transitions have cleared.
 */
const publishKeyboard = system([write(Keyboard)], (keyboard) => keyboard.publish())
    .forceOnMainThread()
    .meta({
        name: '@dark-star/input/publishKeyboard',
        displayName: 'Publish Keyboard Input',
        description: 'Publishes pending keyboard input before systems read the tick snapshot.'
    });

/**
 * Installs physical keyboard input for a browser world.
 *
 * @remarks
 * Registers the {@link Keyboard} resource and the `publishKeyboard` system.
 * The resource listens for keydown, keyup, and blur on the browser window.
 * Install the plugin before gameplay systems that use `read(Keyboard)` so
 * they see the current tick's snapshot.
 */
export const BrowserKeyboard = plugin((builder) => {
    builder.registerResource(Keyboard).registerSystem(publishKeyboard);
}).meta({
    name: '@dark-star/input/BrowserKeyboard',
    displayName: 'Browser Keyboard',
    description:
        'Captures physical keyboard keys and publishes their held, pressed, and released state.'
});
