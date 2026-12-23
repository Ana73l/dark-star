import { NIL_ID, assert, query, read } from '@dark-star/ecs';
import type { EntityId, World } from '@dark-star/ecs';
import { ActiveCamera } from '@dark-star/graphics';

import { CellStatus } from '../building/build-grid';
import { BuildPreview } from '../building/build-preview.component';
import { BuildResult, Purchase } from '../building/build-result.component';
import { SelectedTower } from '../building/selected-tower.component';
import { TowerLevel } from '../building/tower-level.component';
import { TOWER_COST, TOWER_LEVELS } from '../building/tower-levels';
import { BaseHealth } from '../core/base-health.component';
import { MatchPhase, MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Gold } from '../economy/gold.component';
import { WaveConfig } from '../enemy-ai/wave-config.component';
import { SECTOR_NAMES } from '../enemy-ai/path-data';
import { FIRST_WAVE_DELAY, NEXT_WAVE_DELAY, WAVES } from '../enemy-ai/waves';
import { isOverview } from '../scene/camera';
import { CameraControls } from '../scene/camera-controls.component';
import { CAMPAIGN_SECTOR } from '../terrain/campaign-terrain';

const activeCamera = query().with(ActiveCamera, CameraControls).select(read(CameraControls));
const buildMessages: Record<number, string> = {
    [Purchase.Built]: 'Cannon built.',
    [Purchase.Upgraded]: 'Cannon upgraded.',
    [Purchase.Occupied]: 'That building position is occupied.',
    [Purchase.InsufficientGold]: `You need ${TOWER_COST} gold to build here.`,
    [Purchase.Paused]: 'Building is paused.',
    [Purchase.ChoosePad]: 'Choose a blue pad on the high ground.',
    [Purchase.Blocked]: 'Choose a grass tile.'
};

const placementHints: Record<number, string> = {
    [CellStatus.Open]: 'Empty cell. Click to build.',
    [CellStatus.Occupied]: 'That cell is occupied.',
    [CellStatus.Blocked]: 'Choose a grass tile.'
};

const element = <T extends HTMLElement>(id: string): T => {
    const node = document.getElementById(id) as T | null;
    assert(node, `Missing battlefield control ${id}`);

    return node;
};

const text = (node: HTMLElement, value: string): void => {
    if (node.textContent !== value) {
        node.textContent = value;
    }
};

/** Resolves the DOM controls once after the page has loaded. */
export const getHudControls = () => {
    const canvas = document.querySelector('canvas');
    assert(canvas, 'The battlefield is missing its canvas');

    return {
        canvas,
        build: element<HTMLButtonElement>('build'),
        upgrade: element<HTMLButtonElement>('upgrade'),
        pause: element<HTMLButtonElement>('pause'),
        overview: element<HTMLButtonElement>('overview'),
        sector: element<HTMLSelectElement>('sector'),
        backendChoice: element<HTMLSelectElement>('backend'),
        mode: element<HTMLAnchorElement>('mode'),
        status: element('status'),
        metrics: element('metrics')
    };
};

/** Presents committed ECS state in the mission banner, command bar and tower inspector. */
export const bindHud = (world: World, controls: ReturnType<typeof getHudControls>, stress: boolean) => {
    const { canvas, build, upgrade, pause, sector, overview } = controls;
    const mission = element('mission-state');
    const waveLabel = element('wave-label');
    const countdown = element<HTMLProgressElement>('countdown');
    const restart = element<HTMLButtonElement>('restart');
    const goldText = element('gold');
    const integrity = element('integrity');
    const health = element<HTMLMeterElement>('health');
    const feedback = element('feedback');
    const towerPanel = element('tower-panel');
    const levelDisplay = element('tower-level');
    const damageDisplay = element('tower-damage');
    const rangeDisplay = element('tower-range');
    const rateDisplay = element('tower-rate');

    const base = read(BaseHealth).resolve(world);
    const gold = read(Gold).resolve(world);
    const wave = read(WaveConfig).resolve(world);
    const match = read(MatchState).resolve(world);
    const purchase = read(BuildResult).resolve(world);
    const preview = read(BuildPreview).resolve(world);
    const selected = read(SelectedTower).resolve(world);
    const cameras = activeCamera.resolve(world);
    let tower: EntityId = NIL_ID;
    let level: { readonly rank: number } | undefined;

    sector.replaceChildren(...SECTOR_NAMES.map((name, index) => new Option(name, String(index))));
    sector.value = String(CAMPAIGN_SECTOR);
    sector.disabled = !stress;
    element('sector-control').hidden = !stress;
    overview.disabled = false;
    text(element('build-cost'), `${TOWER_COST} gold`);
    restart.addEventListener('click', () => location.reload());

    return {
        selectedTower: () => selected.id,
        update(): void {
            const ended = match.phase === MatchPhase.Victory || match.phase === MatchPhase.Defeat;
            const preparing = match.phase === MatchPhase.Preparation;
            const playing = simulating(match);
            pause.disabled = ended;
            build.disabled = !playing;
            text(pause, match.paused ? 'Resume' : 'Pause');
            build.setAttribute('aria-pressed', String(!!purchase.mode && playing));
            canvas.classList.toggle('placing', !!purchase.mode && playing);
            cameras.each((controls) => {
                sector.value = String(controls.sector);
                text(overview, isOverview(controls.zoom, stress) ? 'Return to battlefield' : 'Overview');
            });

            const waveNumber = wave.waveId + (preparing ? 1 : 0);
            text(waveLabel, stress ? 'Stress test' : `Ironwood · Wave ${waveNumber} of ${WAVES.length}`);
            countdown.hidden = !preparing;
            restart.hidden = !ended;
            if (preparing) {
                countdown.max = wave.waveId === 0 ? FIRST_WAVE_DELAY : NEXT_WAVE_DELAY;
                countdown.value = wave.countdown;
            }
            if (ended) {
                text(mission, match.phase === MatchPhase.Victory ? 'Stronghold held' : 'Stronghold lost');
            } else if (match.paused) {
                text(mission, 'Paused');
            } else if (preparing) {
                text(mission, `Next wave in ${Math.ceil(wave.countdown)}s`);
            } else {
                text(mission, stress ? 'Battlefield stress test' : 'Assault underway');
            }

            text(goldText, gold.value.toLocaleString());
            text(integrity, `${base.current} / ${base.max}`);
            health.max = base.max;
            health.value = base.current;
            const placement = purchase.mode
                ? placementHints[preview.cell] ||
                  (stress ? buildMessages[Purchase.ChoosePad] : buildMessages[Purchase.Blocked])
                : '';
            const hint = preparing && wave.waveId === 0 ? 'Build cannons before the first wave.' : '';
            text(feedback, ended ? '' : buildMessages[purchase.status] || placement || hint);

            if (tower !== selected.id) {
                tower = selected.id;
                level = tower === NIL_ID ? undefined : (world.registry.getComponent(tower, TowerLevel) ?? undefined);
            }
            towerPanel.hidden = !level || ended;
            if (level && !ended) {
                const rank = level.rank;
                const current = TOWER_LEVELS[rank];
                const next = TOWER_LEVELS[rank + 1];
                text(levelDisplay, `Level ${rank + 1} / ${TOWER_LEVELS.length}`);
                text(damageDisplay, next ? `${current.damage} → ${next.damage}` : String(current.damage));
                text(rangeDisplay, next ? `${current.range} → ${next.range}` : String(current.range));
                text(
                    rateDisplay,
                    next ? `${current.shotsPerSecond} → ${next.shotsPerSecond}` : String(current.shotsPerSecond)
                );
                text(upgrade, next ? `Upgrade · ${next.cost} gold` : 'Fully upgraded');
                upgrade.disabled = !playing || !next || gold.value < next.cost;
            }
        }
    };
};
