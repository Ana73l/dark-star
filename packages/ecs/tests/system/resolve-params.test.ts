import { describe, expect, it } from 'vitest';

import { read } from '../../src/access';
import { resolveParams } from '../../src/system/resolve-params';
import { isSystemParameter } from '../../src/system/system-parameter';

describe('system parameters', () => {
	it('identifies system parameters', () => {
		const param = {
			resolve: () => 'value'
		};

		expect(isSystemParameter(param)).toBe(true);
		expect(isSystemParameter(null)).toBe(false);
		expect(isSystemParameter({})).toBe(false);
	});

	it('resolves params and validates access targets', () => {
		const target = {
			resolve: () => 'target'
		};

		let validated = 0;
		const params = [read(target)];
		const resolved = resolveParams(params, {} as any, {
			validateAccessTarget: (param) => {
				expect(param).toBe(target);
				validated++;
			}
		});

		expect(resolved[0]).toBe('target');
		expect(validated).toBe(1);
	});

	it('throws on invalid params', () => {
		expect(() => resolveParams([{} as any], {} as any)).toThrow();
	});

	it('rejects main-thread-only targets during validation', () => {
		const mainOnly = {
			mainThreadOnly: true,
			resolve: () => 'value',
			conflictsWith: () => false
		};

		expect(() =>
			resolveParams([read(mainOnly)], {} as any, {
				validateAccessTarget: (param) => {
					if ((param as any).mainThreadOnly) {
						throw new Error('main thread only');
					}
				}
			})
		).toThrow();
	});
});
