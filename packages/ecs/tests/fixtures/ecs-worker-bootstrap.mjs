export const state = {
	componentIds: null,
	pageChanges: null,
	orderCounts: null,
	initialResourceChanges: null,
	eventInitialization: null,
	eventChanges: [],
	resourceChanges: [],
	pendingResourceChanges: undefined,
	tables: [],
	pages: [],
	entityPages: [],
	runSystem: [],
	runSystemBatch: [],
	runJobQueue: [],
	drainCount: 0,
	disposeCount: 0,
	flushResult: []
};

const world = {
	tables: {
		createTable: (payload) => {
			state.tables.push(payload);
		},
		createPage: (payload) => {
			state.pages.push(payload);
		}
	},
	registry: {
		createEntityIndexPage: (payload) => {
			state.entityPages.push(payload);
		}
	},
	executor: {
		runSystem: async (systemId) => {
			state.runSystem.push(systemId);
		},
		runSystemBatch: async (systemId, batch) => {
			state.runSystemBatch.push({ systemId, batch });
		},
		runJobQueue: async (payload, epoch) => {
			state.runJobQueue.push({ payload, epoch });
		}
	},
	commands: {
		get length() {
			return state.flushResult.length;
		},
		drain: () => {
			state.drainCount++;
			return state.flushResult;
		}
	},
	events: {
		refreshSharedCounts: () => {},
		applyChanges: (changes) => state.eventChanges.push(...changes),
		drainChanges: () => undefined
	},
	syncComponentIds: (ids) => {
		state.componentIds = ids;
	},
	initializePageChanges: (revisions) => {
		state.pageChanges = revisions;
	},
	assertOrderCounts: (systems, events, resources) => {
		state.orderCounts = [systems, events, resources];
	},
	initializeResources: (changes) => {
		state.initialResourceChanges = changes;
	},
	initializeEvents: (producer, changes) => {
		state.eventInitialization = { producer, changes };
	},
	drainResourceChanges: () => {
		const changes = state.pendingResourceChanges;
		state.pendingResourceChanges = undefined;
		return changes;
	},
	applyResourceChanges: (changes) => {
		state.resourceChanges.push(...changes);
	},
	dispose: () => {
		state.disposeCount++;
	}
};

export default async () => world;
