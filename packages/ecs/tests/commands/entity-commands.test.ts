import { describe, expect, it } from 'vitest';

import { EntityCommands } from '../../src/commands/command-buffer';


describe('EntityCommands', () => {
	it('resolves to world command buffer', () => {
		const buffer = { flush: () => undefined } as any;
		const world = { commands: buffer } as any;

		const resolved = EntityCommands.resolve(world);
		expect(resolved).toBe(buffer);
	});

	it('does not conflict with other parameters', () => {
		expect(EntityCommands.conflictsWith({})).toBe(false);
	});
});
