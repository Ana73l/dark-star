import { onCleanup, onMount } from 'solid-js';

const CURSOR_SIZE = 32;

/**
 * Browsers can drop a native cursor when its bitmap crosses the viewport edge.
 * Draw it in the top layer only in that margin, leaving normal pointer movement
 * to the browser. Mirroring the arrow keeps its tip on the actual click point.
 */
export const EdgeCursor = () => {
	let cursor!: HTMLDivElement;

	onMount(() => {
		if (!cursor.showPopover) {
			return;
		}

		const listeners = new AbortController();
		const { signal } = listeners;
		let visible = false;

		const hide = () => {
			if (visible) {
				cursor.hidePopover();
				visible = false;
			}
		};

		const move = (event: PointerEvent) => {
			const { clientX: x, clientY: y } = event;
			const right = window.innerWidth - x;
			const bottom = window.innerHeight - y;
			const inside = x >= 0 && y >= 0 && right > 0 && bottom > 0;
			if (event.pointerType !== 'mouse' || !inside || Math.min(x, y, right, bottom) >= CURSOR_SIZE) {
				hide();
				return;
			}

			const scaleX = right < CURSOR_SIZE ? -1 : 1;
			const scaleY = bottom < CURSOR_SIZE ? -1 : 1;
			cursor.style.transform = `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})`;
			if (!visible) {
				cursor.showPopover();
				visible = true;
			}
		};

		window.addEventListener('pointermove', move, { signal });
		window.addEventListener('pointerdown', move, { signal });
		window.addEventListener('pointercancel', hide, { signal });
		document.documentElement.addEventListener('pointerleave', hide, { signal });
		window.addEventListener('blur', hide, { signal });
		window.addEventListener('resize', hide, { signal });
		onCleanup(() => listeners.abort());
	});

	return <div ref={cursor} class="edge-cursor" popover="manual" aria-hidden="true" />;
};
