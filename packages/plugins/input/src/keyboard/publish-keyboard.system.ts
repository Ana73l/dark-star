import { system, write } from '@dark-star/ecs';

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
export const publishKeyboard = system([write(Keyboard)], (keyboard) => keyboard.publish())
    .forceOnMainThread()
    .meta({
        name: '@dark-star/input/publishKeyboard',
        displayName: 'Publish Keyboard Input',
        description: 'Publishes pending keyboard input before systems read the tick snapshot.'
    });
