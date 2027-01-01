import { Show } from 'solid-js';

import type { Match } from '../use-match';

/** A failed download can be retried in place, while victory and defeat start a fresh match. */
export const MatchResult = (props: { match: Match }) => (
	<Show when={props.match.result()}>{title =>
		<section class="result panel" role="status">
			<h2>{title()}</h2>
			<button id="restart" class="metal primary" onClick={props.match.restart}>
				{props.match.failed() ? 'Retry download' : 'Play again'}
			</button>
		</section>
	}</Show>
);

/** A startup or frame error can leave the HUD without a world or a renderer. */
export const BattlefieldError = (props: { error: unknown }) => {
	const fallback = new URL(location.href);
	fallback.searchParams.delete('renderer');

	return (
		<section class="result panel" role="alert">
			<h2>Battlefield unavailable</h2>
			<p>{props.error instanceof Error ? props.error.message : String(props.error)}</p>
			<a class="metal" href={fallback.href}>Retry with WebGL2</a>
		</section>
	);
};
