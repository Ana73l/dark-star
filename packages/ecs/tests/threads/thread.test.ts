import { describe, expect, it } from 'vitest';

import { thread } from '../../src/threads/thread';


describe('Thread parameter', () => {
	it('conflicts with itself and resolves from world', () => {
		const param = thread('worker.js');
		const handle = { id: 'handle' } as any;
		const world = {
			threads: {
				dedicated: {
					get: () => handle
				}
			}
		} as any;

		expect(param.conflictsWith(param)).toBe(true);
		expect(param.conflictsWith({ target: param })).toBe(true);
		expect(param.conflictsWith({})).toBe(false);
		expect(param.resolve(world)).toBe(handle);
	});
});
