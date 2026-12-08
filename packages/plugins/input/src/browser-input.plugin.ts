import { plugin, type Plugin } from '@dark-star/ecs';

import type { BrowserInputOptions } from './browser-input-options';
import { BrowserKeyboard } from './keyboard/browser-keyboard.plugin';
import { BrowserMouse } from './mouse/browser-mouse.plugin';

const browserInput = (target?: BrowserInputOptions['target']): Plugin => {
	const options = { target };
	return plugin((builder) => {
		builder
			.addPlugin(BrowserKeyboard(options))
			.addPlugin(BrowserMouse(options));
	}).meta({
		name: '@dark-star/input/BrowserInput',
		displayName: 'Browser Input',
		description: 'Installs raw keyboard and mouse input for a browser game or simulation.'
	});
};

const defaultBrowserInput = browserInput();

/**
 * Creates a plugin for both browser keyboard and mouse input.
 *
 * @remarks
 * Composes {@link BrowserKeyboard} and {@link BrowserMouse}. Add it in the shared
 * world bootstrap before registering systems that read either device so the
 * publishers run before those readers. Both devices use the same event target.
 *
 * @param options - Input surface to use in the main world. Defaults to the browser window.
 * @returns The plugin descriptor to pass to `addPlugin()`.
 */
export const BrowserInput = (options?: BrowserInputOptions): Plugin => {
	const target = options?.target;
	return target === undefined ? defaultBrowserInput : browserInput(target);
};
