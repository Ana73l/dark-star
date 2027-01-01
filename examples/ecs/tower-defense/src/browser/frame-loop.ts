// Bound movement and wave spawning if the foreground tab stalls without losing focus.
const MAX_DELTA_SECONDS = 0.1;

/**
 * Runs one asynchronous game tick at a time while the page is visible and focused.
 * The first frame after a break establishes a new time origin, so the simulation
 * never catches up on time spent in another tab or window.
 */
export const startFrameLoop = (
    onFrame: (now: number, deltaSeconds: number) => Promise<void>,
    signal: AbortSignal
): void => {
    let previous: number | undefined;
    let animation: number | undefined;
    let active = false;
    let ticking = false;

    const frame = async (now: number): Promise<void> => {
        animation = undefined;
        const deltaSeconds = Math.min((now - (previous ?? now)) / 1000, MAX_DELTA_SECONDS);
        previous = now;

        ticking = true;
        await onFrame(now, deltaSeconds);
        ticking = false;
        if (active) {
            animation = requestAnimationFrame(frame);
        }
    };

    const suspend = (): void => {
        active = false;
        previous = undefined;
        if (animation !== undefined) {
            cancelAnimationFrame(animation);
            animation = undefined;
        }
    };

    const syncFocus = (): void => {
        if (document.hidden || !document.hasFocus()) {
            suspend();
        } else if (!active && !signal.aborted) {
            active = true;
            // A tick still waiting on workers will schedule its own successor.
            if (!ticking) {
                animation = requestAnimationFrame(frame);
            }
        }
    };

    window.addEventListener('blur', suspend, { signal });
    window.addEventListener('focus', syncFocus, { signal });
    window.addEventListener('pagehide', suspend, { signal });
    window.addEventListener('pageshow', syncFocus, { signal });
    document.addEventListener('visibilitychange', syncFocus, { signal });
    signal.addEventListener('abort', suspend, { once: true });
    syncFocus();
};
