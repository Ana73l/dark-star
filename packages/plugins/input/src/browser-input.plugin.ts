import { plugin } from '@dark-star/ecs';

import { BrowserKeyboard } from './keyboard/browser-keyboard.plugin';
import { BrowserMouse } from './mouse/browser-mouse.plugin';

/**
 * Installs both browser keyboard and mouse input.
 *
 * @remarks
 * Composes {@link BrowserKeyboard} and {@link BrowserMouse}. Add it in the shared
 * world bootstrap before registering systems that read either device so the
 * publishers run before those readers.
 */
export const BrowserInput = plugin((builder) => {
	builder
		.addPlugin(BrowserKeyboard)
		.addPlugin(BrowserMouse);
})
	.meta({
		name: '@dark-star/input/BrowserInput',
		displayName: 'Browser Input',
		description: 'Installs raw keyboard and mouse input for a browser game or simulation.'
	});
