import { system, write } from '@dark-star/ecs';

import { resolveBrowserInputTarget, type BrowserInputOptions } from '../browser-input-options';

import { Mouse } from './mouse.resource';

/**
 * Creates a startup system that connects the world's mouse resource to a browser surface.
 *
 * @remarks
 * `BrowserMouse()` registers this system in `Startup`. Each main world resolves the
 * selector after its resources initialize and removes the listeners on disposal.
 * An element target also captures drags and suppresses native wheel scrolling.
 *
 * @param target - HTML element or CSS selector. Defaults to the browser window.
 * @returns A system that attaches the listeners once when registered in `Startup`.
 */
export const attachMouse = (target?: BrowserInputOptions['target']) =>
    system([write(Mouse)], (mouse) => {
        mouse.attach(resolveBrowserInputTarget(target));
    })
        .forceOnMainThread()
        .meta({
            name: '@dark-star/input/attachMouse',
            displayName: 'Attach Mouse Input',
            description:
                'Connects browser mouse listeners to the configured input surface during startup.'
        });
