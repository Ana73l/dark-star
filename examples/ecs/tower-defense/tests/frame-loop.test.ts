import { afterEach, expect, it, vi } from 'vitest';

import { startFrameLoop } from '../src/browser/frame-loop';

afterEach(() => vi.unstubAllGlobals());

const createPage = () => {
	const view = new EventTarget();
	const page = Object.assign(new EventTarget(), {
		hidden: false,
		focused: true,
		hasFocus: (): boolean => page.focused
	});
	const session = new AbortController();
	const pending = new Map<number, (now: number) => Promise<void>>();
	let id = 0;
	vi.stubGlobal('window', view);
	vi.stubGlobal('document', page);
	vi.stubGlobal('requestAnimationFrame', (frame: (now: number) => Promise<void>) => {
		pending.set(id, frame);
		return id++;
	});
	vi.stubGlobal('cancelAnimationFrame', (handle: number) => pending.delete(handle));

	const step = (now: number) => {
		expect(pending.size).toBe(1);
		const [[handle, frame]] = pending;
		pending.delete(handle);
		return frame(now);
	};

	return { view, page, session, pending, step };
};

it('waits for visibility and focus, then discards time spent away', async () => {
	const { view, page, session, pending, step } = createPage();
	const deltas: number[] = [];
	page.hidden = true;
	startFrameLoop(async (_, delta) => {
		deltas.push(delta);
	}, session.signal);
	expect(pending.size).toBe(0);

	page.hidden = false;
	page.dispatchEvent(new Event('visibilitychange'));
	await step(100);
	await step(116);
	page.hidden = true;
	page.dispatchEvent(new Event('visibilitychange'));
	expect(pending.size).toBe(0);

	page.focused = false;
	page.hidden = false;
	page.dispatchEvent(new Event('visibilitychange'));
	expect(pending.size).toBe(0);
	page.focused = true;
	view.dispatchEvent(new Event('focus'));
	view.dispatchEvent(new Event('pageshow'));
	await step(10_116);
	await step(10_124);
	expect(deltas).toEqual([0, 0.016, 0, 0.008]);
});

it('resumes once after a window switch during an asynchronous tick', async () => {
	const { view, session, pending, step } = createPage();
	const tick = Promise.withResolvers<void>();
	const frame = vi.fn(() => tick.promise);
	startFrameLoop(frame, session.signal);
	const first = step(50);
	view.dispatchEvent(new Event('blur'));
	view.dispatchEvent(new Event('focus'));
	expect(pending.size).toBe(0);
	tick.resolve();
	await first;
	await step(5_050);
	expect(frame).toHaveBeenLastCalledWith(5_050, 0);

	view.dispatchEvent(new Event('blur'));
	expect(pending.size).toBe(0);
	view.dispatchEvent(new Event('focus'));
	session.abort();
	view.dispatchEvent(new Event('focus'));
	expect(pending.size).toBe(0);
});

it('bounds a foreground stall and returns to the actual frame interval immediately', async () => {
	const { session, step } = createPage();
	const frame = vi.fn(async () => {});
	startFrameLoop(frame, session.signal);
	await step(50);
	await step(5_050);
	expect(frame).toHaveBeenLastCalledWith(5_050, 0.1);
	await step(5_070);
	expect(frame).toHaveBeenLastCalledWith(5_070, 0.02);
});
