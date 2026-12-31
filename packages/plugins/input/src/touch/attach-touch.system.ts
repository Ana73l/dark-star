import { system, write } from '@dark-star/ecs';

import { resolveBrowserInputTarget, type BrowserInputOptions } from '../browser-input-options';

import { Touch } from './touch.resource';

/**
 * Creates the startup system that connects {@link Touch} to the input surface.
 *
 * @remarks
 * The main world resolves the selector once its resources are ready. An
 * element target captures each finger independently so a contact can
 * continue beyond its bounds. Disposing the world releases any capture.
 *
 * @param target - HTML element or CSS selector. Defaults to the browser window.
 * @returns A system to register in `Startup` when installing the device manually.
 */
export const attachTouch = (target?: BrowserInputOptions['target']) =>
	system([write(Touch)], (touch) => {
		touch.attach(resolveBrowserInputTarget(target));
	})
		.forceOnMainThread()
		.meta({
			name: '@dark-star/input/attachTouch',
			displayName: 'Attach Touch Input',
			description: 'Connects browser touch listeners to the configured input surface during startup.'
		});
