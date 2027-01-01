import { createComponent, createRoot } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { AssetStatus } from '@dark-star/assets';
import { NIL_ID, createWorld, write, type World } from '@dark-star/ecs';
import { WorldProvider } from '@dark-star/solid';

import { readGameOptions } from '../src/browser/game-options';
import { CellStatus } from '../src/building/build-grid';
import { BuildResult, Purchase } from '../src/building/build-result.component';
import { SelectedTower } from '../src/building/selected-tower.component';
import { TowerLevel } from '../src/building/tower-level.component';
import { TOWER_LEVELS } from '../src/building/tower-levels';
import { MatchPhase, MatchState } from '../src/core/match-state.component';
import { PauseRequested } from '../src/core/pause-requested.event';
import { WaveLoad } from '../src/scene/wave-load.resource';
import { selectionFeedback } from '../src/ui/commands/feedback';
import { useTowerSelection } from '../src/ui/commands/use-tower-selection';
import { useMatch } from '../src/ui/use-match';

// Use the browser reactivity implementation in Node without mounting a canvas.
vi.mock('solid-js', () => vi.importActual('solid-js/dist/solid.js'));

const createMatch = () => createWorld()
	.registerComponent(MatchState, { phase: MatchPhase.Preparation, paused: 0 })
	.registerComponent(BuildResult, { status: Purchase.None, mode: 0 })
	.registerComponent(SelectedTower, { id: NIL_ID, column: 0, row: 0 })
	.registerComponent(TowerLevel)
	.registerResource(WaveLoad)
	.registerEvent(PauseRequested)
	.build();

const mount = (world: World) => createRoot(unmount => {
	let match!: ReturnType<typeof useMatch>;
	let selection!: ReturnType<typeof useTowerSelection>;

	createComponent(WorldProvider, {
		world,
		get children() {
			match = useMatch();
			selection = useTowerSelection(match.playing);
			return null;
		}
	});

	world.onDispose(unmount);
	return { match, selection };
});

describe('HUD subscriptions', () => {
	it('follows the selected cannon and clears the upgrade preview when its entity disappears', async () => {
		await using world = await createMatch();
		const { selection } = mount(world);
		const first = world.registry.createEntity([TowerLevel]);
		const last = world.registry.createEntity([TowerLevel], level => {
			level.rank = TOWER_LEVELS.length - 1;
		});
		expect(selection.rank()).toBeUndefined();

		write(SelectedTower).resolve(world).id = first;
		await world.tick();
		expect(selection.rank()).toBe(0);
		expect(selection.next()).toBe(TOWER_LEVELS[1]);

		write(SelectedTower).resolve(world).id = last;
		await world.tick();
		expect(selection.rank()).toBe(TOWER_LEVELS.length - 1);
		expect(selection.next()).toBeUndefined();

		world.registry.destroyEntity(last);
		await world.tick();
		expect(selection.rank()).toBeUndefined();
		expect(selection.next()).toBeUndefined();
	});

	it('suspends placement while paused and after the match ends', async () => {
		await using world = await createMatch();
		const { match, selection } = mount(world);
		write(BuildResult).resolve(world).mode = 1;
		await world.tick();
		expect(selection.placing()).toBe(true);

		write(MatchState).resolve(world).paused = 1;
		await world.tick();
		expect(match.paused()).toBe(true);
		expect(selection.placing()).toBe(false);

		write(MatchState).resolve(world).paused = 0;
		await world.tick();
		expect(selection.placing()).toBe(true);

		write(MatchState).resolve(world).phase = MatchPhase.Defeat;
		await world.tick();
		expect(selection.placing()).toBe(false);
		expect(match.result()).toBe('Stronghold lost');
	});

	it('retries a failed download in the same world and clears the overlay on the next tick', async () => {
		await using world = await createMatch();
		const { match } = mount(world);
		const load = world.resources.get(WaveLoad);
		load.status = AssetStatus.Failed;
		expect(match.result()).toBeUndefined();
		await world.tick();
		expect(match.failed()).toBe(true);
		expect(match.result()).toContain('Could not load');

		match.restart();
		expect(load.status).toBe(AssetStatus.Unloaded);
		await world.tick();
		expect(match.result()).toBeUndefined();
		expect(match.preparing()).toBe(true);
	});
});

it('prioritizes overview instructions and purchase feedback over the current placement hint', () => {
	const placing = { overview: false, grid: true, placing: true, selected: false, maxLevel: false };
	const built = { ...placing, status: Purchase.Built, cell: CellStatus.Occupied };
	expect(selectionFeedback({ ...built, overview: true })).toContain('battlefield');
	expect(selectionFeedback(built)).toBe('Cannon built.');
	expect(selectionFeedback({ ...placing, cell: CellStatus.Occupied })).toContain('occupied');
	expect(selectionFeedback({ ...placing, cell: CellStatus.Open })).toContain('here');
	expect(selectionFeedback(placing)).toContain('grass tile');
	expect(selectionFeedback({ ...placing, grid: false })).toContain('blue pad');
});

it('keeps graphics and profiling options when switching maps and resets map-specific settings', () => {
	const url = new URL('https://example.test/demos/td/?mode=stress&enemies=50000&shadows=off&renderer=webgpu&profile');
	const stress = readGameOptions(url);
	expect(stress).toMatchObject({ stress: true, enemies: 50000, shadows: false });
	expect(url.searchParams.get('mode')).toBe('stress');

	const campaign = readGameOptions(new URL(stress.alternateModeUrl));
	expect(campaign).toMatchObject({ stress: false, renderer: 'webgpu', profile: true });
	expect(campaign.enemies).toBeUndefined();
	expect(campaign.shadows).toBeUndefined();
	expect(new URL(campaign.alternateModeUrl).searchParams.get('mode')).toBe('stress');
});
