import { Show, createMemo } from 'solid-js';
import { query } from '@dark-star/ecs';
import { useComponent, useQuery, useSingleton, useWorld } from '@dark-star/solid';

import { Boss } from '../../combat/boss.tag';
import { Health } from '../../combat/health.component';
import { Battlefield } from '../../config/battlefield.resource';
import { creatures } from '../../config/creatures';
import { WaveState } from '../../enemy-ai/wave-state.component';
import type { Match } from '../use-match';

const bosses = query().with(Boss, Health);

/** Subscribe to the lone boss only while its wave is active. */
const BossHealth = () => {
	const ids = useQuery(bosses);
	const health = useComponent(() => ids()[0], Health);

	return (
		<Show when={health()}>
			{hp => (
				<div class="boss-bar">
					<progress
						id="boss-health"
						max={hp().max}
						value={hp().current}
						aria-label="Boss health"
					/>
				</div>
			)}
		</Show>
	);
};

/** Show the next creature during preparation and the map objective for a mixed formation. */
export const WaveBanner = (props: { match: Match }) => {
	const map = useWorld().resources.get(Battlefield);
	const index = useSingleton(WaveState, wave => wave.index);
	const countdown = useSingleton(WaveState, wave => wave.countdown);
	const formation = () => map.waves[index() ?? 0];
	const label = createMemo(() => {
		if (map.waves.length === 1 && !formation().boss) {
			return 'Endless assault';
		}
		const prefix = formation().boss ? 'Boss wave' : 'Wave';
		return `${prefix} ${(index() ?? 0) + 1} / ${map.waves.length}`;
	});

	const title = createMemo(() => {
		const roster = formation().creatures;
		return roster.length === 1 ? creatures[roster[0]].name : map.objective;
	});

	const status = createMemo(() => {
		const result = props.match.result();
		if (result) {
			return result;
		}
		if (props.match.paused()) {
			return 'Paused';
		}
		if (props.match.preparing()) {
			const seconds = Math.ceil(countdown() ?? 0);
			return seconds > 0 ? 'Next wave in ' + seconds + 's' : 'Loading next wave…';
		}
		return title();
	});

	return (
		<section class="mission" aria-label="Mission">
			<div id="wave-label">
				{label()}
				<Show when={props.match.preparing() && map.waves.length > 1}>
					<span class="formation"> · {title()}</span>
				</Show>
			</div>
			<div id="mission-state">{status()}</div>
			<Show when={props.match.preparing() && formation().delay > 0}>
				<progress
					id="countdown"
					max={formation().delay}
					value={countdown() ?? 0}
					aria-label="Preparation time left"
				/>
			</Show>
			<Show when={formation().boss && !props.match.preparing()}>
				<BossHealth />
			</Show>
		</section>
	);
};
