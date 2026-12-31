import { plugin, type Plugin } from '@dark-star/ecs';

import type { BrowserInputOptions } from './browser-input-options';
import { BrowserKeyboard } from './keyboard/browser-keyboard.plugin';
import { BrowserMouse } from './mouse/browser-mouse.plugin';
import { BrowserPen } from './pen/browser-pen.plugin';
import { BrowserTouch } from './touch/browser-touch.plugin';

const browserInput = (target?: BrowserInputOptions['target']): Plugin => {
	const options = { target };
	return plugin((builder) => {
		builder
			.addPlugin(BrowserKeyboard(options))
			.addPlugin(BrowserMouse(options))
			.addPlugin(BrowserTouch(options))
			.addPlugin(BrowserPen(options));
	}).meta({
		name: '@dark-star/input/BrowserInput',
		displayName: 'Browser Input',
		description: 'Installs keyboard, mouse, touch and pen input for a browser game or simulation.'
	});
};

const defaultBrowserInput = browserInput();

/**
 * Creates a plugin for keyboard, mouse, touch and pen input on one surface.
 *
 * @remarks
 * Composes {@link BrowserKeyboard}, {@link BrowserMouse}, {@link BrowserTouch}
 * and {@link BrowserPen}. Each publisher runs in `InputPhase` under `PreTick`,
 * so readers in `Tick` can register before or after the plugin. Install device
 * plugins individually to choose different targets or a subset of devices.
 *
 * @param options - Input surface to use in the main world. Defaults to the browser window.
 * @returns The plugin descriptor to pass to `addPlugin()`.
 */
export const BrowserInput = (options?: BrowserInputOptions): Plugin => {
	const target = options?.target;
	return target === undefined ? defaultBrowserInput : browserInput(target);
};
