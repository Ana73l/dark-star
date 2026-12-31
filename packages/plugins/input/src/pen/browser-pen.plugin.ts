import { Startup, plugin, type Plugin } from '@dark-star/ecs';

import type { BrowserInputOptions } from '../browser-input-options';
import { InputEventSequence } from '../input-event-sequence.resource';
import { InputPhase } from '../input.phase';

import { attachPen } from './attach-pen.system';
import { PenInputEvent } from './pen-input.event';
import { Pen } from './pen.resource';
import { publishPen } from './publish-pen.system';

const browserPen = (target?: BrowserInputOptions['target']): Plugin =>
	plugin((builder) => {
		builder
			.registerResource(InputEventSequence)
			.registerResource(Pen)
			.registerEvent(PenInputEvent)
			.registerSystem(attachPen(target), Startup)
			.registerSystem(publishPen, InputPhase);
	}).meta({
		name: '@dark-star/input/BrowserPen',
		displayName: 'Browser Pen',
		description: 'Tracks the primary pen, including hover, buttons, pressure and tilt.'
	});

const defaultBrowserPen = browserPen();

/**
 * Creates a plugin for the primary browser pen.
 *
 * @remarks
 * Registers the {@link Pen} snapshot and {@link PenInputEvent} stream.
 * {@link attachPen} connects the surface in {@link Startup}, and
 * {@link publishPen} publishes pen samples and button transitions in {@link InputPhase}.
 * The plugin ignores mouse, touch and secondary pen pointers.
 *
 * @param options - Input surface to use in the main world. Defaults to the browser window.
 * @returns The plugin descriptor to pass to `addPlugin()`.
 */
export const BrowserPen = (options?: BrowserInputOptions): Plugin => {
	const target = options?.target;
	return target === undefined ? defaultBrowserPen : browserPen(target);
};
