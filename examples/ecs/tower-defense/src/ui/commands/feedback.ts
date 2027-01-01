import { CellStatus } from '../../building/build-grid';
import { Purchase } from '../../building/build-result.component';
import { TOWER_COST } from '../../building/tower-levels';

const messages: Record<number, string> = {
	[Purchase.Built]: 'Cannon built.',
	[Purchase.Upgraded]: 'Cannon upgraded.',
	[Purchase.Occupied]: 'That building position is occupied.',
	[Purchase.InsufficientGold]: `You need ${TOWER_COST} gold to build here.`,
	[Purchase.Paused]: 'Building is paused.',
	[Purchase.ChoosePad]: 'Choose a blue pad on the high ground.',
	[Purchase.Blocked]: 'Choose a grass tile beside the road.'
};

interface SelectionContext {
	readonly overview: boolean;
	readonly grid: boolean;
	readonly status?: number;
	readonly placing: boolean;
	readonly cell?: number;
	readonly selected: boolean;
	readonly maxLevel: boolean;
}

/** Camera instructions and purchase results take priority over contextual building hints. */
export const selectionFeedback = (context: SelectionContext): string => {
	if (context.overview) {
		return 'Select a location on the battlefield to inspect it.';
	}

	const message = messages[context.status ?? Purchase.None];
	if (message) {
		return message;
	}
	if (context.placing) {
		if (context.cell === CellStatus.Occupied) {
			return messages[Purchase.Occupied];
		}
		if (context.cell === CellStatus.Open) {
			return 'Place a cannon here.';
		}
		return messages[context.grid ? Purchase.Blocked : Purchase.ChoosePad];
	}
	if (context.selected) {
		return context.maxLevel
			? 'This cannon is fully upgraded.'
			: 'Upgrade to improve damage, range and firing speed.';
	}
	return context.grid ? 'Build cannons along the road to defend the keep.' : 'Build on blue pads to guard the approaches.';
};
