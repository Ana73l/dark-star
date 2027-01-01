import { createMemo, createSignal, onCleanup } from 'solid-js';
import { AssetStatus } from '@dark-star/assets';
import { useEmit, useSingleton, useWorld } from '@dark-star/solid';

import { MatchPhase, MatchState } from '../core/match-state.component';
import { PauseRequested } from '../core/pause-requested.event';
import { simulating } from '../core/simulating';
import { WaveLoad } from '../scene/wave-load.resource';

/**
 * Share the committed match state between the status bar, commands and result overlay.
 * Wave downloads finish outside the simulation, so sample their status at the same tick
 * boundary as the Solid bindings. Retrying leaves the current match and its towers intact.
 */
export const useMatch = () => {
    const world = useWorld();
    const match = useSingleton(MatchState);
    const pause = useEmit(PauseRequested);
    const load = world.resources.get(WaveLoad);
    const [failed, setFailed] = createSignal(load.status === AssetStatus.Failed);
    onCleanup(world.onAfterTick(() => setFailed(load.status === AssetStatus.Failed)));

    const playing = createMemo(() => {
        const state = match();
        return !!state && simulating(state);
    });
    const paused = () => !!match()?.paused;
    const preparing = () => match()?.phase === MatchPhase.Preparation;
    const ended = () =>
        match()?.phase === MatchPhase.Defeat || match()?.phase === MatchPhase.Victory;
    const result = createMemo(() => {
        if (ended()) {
            return match()?.phase === MatchPhase.Victory ? 'Stronghold held' : 'Stronghold lost';
        }
        return failed() ? 'Could not load the next wave' : undefined;
    });

    const togglePause = () => {
        if (!ended()) {
            void pause({ toggle: 1 });
        }
    };
    const restart = () => {
        if (failed()) {
            load.status = AssetStatus.Unloaded;
        } else {
            location.reload();
        }
    };

    return { playing, paused, preparing, ended, failed, result, togglePause, restart };
};

export type Match = ReturnType<typeof useMatch>;
