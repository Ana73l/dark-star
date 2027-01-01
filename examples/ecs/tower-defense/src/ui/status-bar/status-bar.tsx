import type { ParentProps } from 'solid-js';
import { useWorld } from '@dark-star/solid';

import { Battlefield } from '../../config/battlefield.resource';
import { crest } from '../emblems';
import type { Match } from '../use-match';

import { ResourceCounters } from './resource-counters';
import { WaveBanner } from './wave-banner';

/** Keep the map title, wave, resources and pause control visible while the menu is closed. */
export const StatusBar = (props: ParentProps<{ match: Match }>) => {
	const map = useWorld().resources.get(Battlefield);
	const pauseLabel = () => props.match.paused() ? 'Resume' : 'Pause';

	return (
		<header class="bar">
			<div class="brand">
				<img class="crest" src={crest} alt="" />
				<div>
					<small>Tower Defense</small>
					<h1>{map.name}</h1>
				</div>
			</div>
			<WaveBanner match={props.match} />
			<div class="right">
				<ResourceCounters />
				<div class="tools">
					<button
						id="pause"
						class="metal"
						classList={{ resume: props.match.paused() }}
						disabled={props.match.ended()}
						onClick={props.match.togglePause}
						aria-label={pauseLabel()}
						title={pauseLabel()}
					/>
					{props.children}
				</div>
			</div>
		</header>
	);
};
