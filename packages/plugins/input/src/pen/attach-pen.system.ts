import { system, write } from '@dark-star/ecs';

import { resolveBrowserInputTarget, type BrowserInputOptions } from '../browser-input-options';

import { Pen } from './pen.resource';

/**
 * Creates the startup system that connects {@link Pen} to the input surface.
 *
 * @remarks
 * The main world resolves the selector once its resources are ready. An
 * element target captures the pen during a stroke so the stroke can
 * continue beyond its bounds. Disposing the world releases any capture.
 *
 * @param target - HTML element or CSS selector. Defaults to the browser window.
 * @returns A system to register in `Startup` when installing the device manually.
 */
export const attachPen = (target?: BrowserInputOptions['target']) =>
	system([write(Pen)], (pen) => {
		pen.attach(resolveBrowserInputTarget(target));
	})
		.forceOnMainThread()
		.meta({
			name: '@dark-star/input/attachPen',
			displayName: 'Attach Pen Input',
			description: 'Connects browser pen listeners to the configured input surface during startup.'
		});
