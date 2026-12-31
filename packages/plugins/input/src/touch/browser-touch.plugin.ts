import { Startup, plugin, type Plugin } from '@dark-star/ecs';

import type { BrowserInputOptions } from '../browser-input-options';
import { InputEventSequence } from '../input-event-sequence.resource';
import { InputPhase } from '../input.phase';

import { attachTouch } from './attach-touch.system';
import { TouchInputEvent } from './touch-input.event';
import { Touch } from './touch.resource';
import { publishTouch } from './publish-touch.system';

const browserTouch = (target?: BrowserInputOptions['target']): Plugin =>
	plugin((builder) => {
		builder
			.registerResource(InputEventSequence)
			.registerResource(Touch)
			.registerEvent(TouchInputEvent)
			.registerSystem(attachTouch(target), Startup)
			.registerSystem(publishTouch, InputPhase);
	}).meta({
		name: '@dark-star/input/BrowserTouch',
		displayName: 'Browser Touch',
		description: 'Tracks simultaneous contacts and publishes ordered touch events.'
	});

const defaultBrowserTouch = browserTouch();

/**
 * Creates a plugin for multitouch input.
 *
 * @remarks
 * Registers the {@link Touch} snapshot and {@link TouchInputEvent} stream.
 * {@link attachTouch} connects the surface in {@link Startup}, and
 * {@link publishTouch} publishes touch transitions in {@link InputPhase}.
 * Use CSS `touch-action` on the surface to control native panning and zooming.
 *
 * @param options - Input surface to use in the main world. Defaults to the browser window.
 * @returns The plugin descriptor to pass to `addPlugin()`.
 */
export const BrowserTouch = (options?: BrowserInputOptions): Plugin => {
	const target = options?.target;
	return target === undefined ? defaultBrowserTouch : browserTouch(target);
};
