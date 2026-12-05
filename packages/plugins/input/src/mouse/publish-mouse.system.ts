import { system, write } from '@dark-star/ecs';

import { Mouse } from './mouse.resource';

/**
 * Publishes the pending pointer and mouse button state for the current tick.
 *
 * @remarks
 * Runs on the main thread, where the window listeners collect input.
 * The `write(Mouse)` dependency orders publication before later systems
 * that declare `read(Mouse)`. Pointer and button views are updated independently
 * when new input is pending or the previous tick's transient values need clearing.
 */
export const publishMouse = system([write(Mouse)], (mouse) => mouse.publish())
    .forceOnMainThread()
    .meta({
        name: '@dark-star/input/publishMouse',
        displayName: 'Publish Mouse Input',
        description: 'Publishes pending mouse input before systems read the tick snapshot.'
    });
