const presets = {
	quick: {
		counts: [1_000, 10_000],
		archetypes: [1, 8],
		components: [2, 4],
		layouts: ['uniform'],
		workers: [2],
		churn: [1],
		warmup: 3,
		samples: 8
	},
	standard: {
		counts: [10_000, 100_000, 1_000_000],
		archetypes: [1, 32],
		components: [2, 8],
		layouts: ['uniform', 'mixed'],
		workers: [4],
		churn: [1, 10],
		warmup: 8,
		samples: 25
	}
};

const scenarios = ['scan', 'pipeline', 'independent', 'frame', 'components', 'entities', 'lookup'];
const spatialScenarios = ['octree-ecs', 'octree-pack', 'grid-pairs'];
const spatial = ['stable', 'moving', 'combat', 'density', 'sleep', 'sleep-density', 'wake'];
export const isSleepScene = (scene) => scene === 'sleep' || scene === 'sleep-density' || scene === 'wake';
const rawScenarios = ['graph-pages', 'graph-roots', 'arena', ...spatialScenarios];
const modes = ['direct', 'single', 'pooled', 'parallel', 'commands', 'synced'];
const loops = ['raw', 'each'];
const layouts = ['uniform', 'mixed'];
const runtimes = ['node', 'deno', 'chromium', 'all'];

const numericList = (name, value, minimum, maximum) => {
	const values = value.split(',').map(Number);
	if (!value || values.some((entry) => !Number.isSafeInteger(entry) || entry < minimum || entry > maximum)) {
		throw new Error(`--${name} expects integers between ${minimum} and ${maximum}`);
	}
	return [...new Set(values)];
};

const choose = (name, value, choices) => {
	const values = [...new Set(value.split(','))];
	if (values.some((entry) => !choices.includes(entry))) {
		throw new Error(`--${name} expects ${choices.join(', ')}`);
	}
	return values;
};

export const parseOptions = (args) => {
	const flags = new Map();
	for (const arg of args) {
		if (arg === '--') {
			continue;
		}
		const match = /^--([a-z-]+)(?:=(.+))?$/.exec(arg);
		if (!match) {
			throw new Error(`Expected an option in --name=value form, received ${arg}`);
		}
		flags.set(match[1], match[2] ?? '');
	}

	const preset = flags.get('preset') ?? 'standard';
	if (!Object.hasOwn(presets, preset)) {
		throw new Error('--preset expects quick or standard');
	}

	const options = { ...presets[preset], scenarios, spatial, awake: [1, 10], modes, loops, runtime: 'node', json: false };
	const numeric = {
		counts: [1, 10_000_000],
		archetypes: [1, 1_024],
		components: [2, 32],
		workers: [2, 64],
		awake: [1, 100],
		warmup: [0, 1_000],
		samples: [1, 1_000]
	};
	const choices = { scenarios: [...scenarios, ...rawScenarios], spatial, modes: [...modes, 'partitioned'], loops, layouts, runtime: runtimes };

	for (const [key, value] of flags) {
		if (key === 'preset') {
			continue;
		}
		if (key === 'json' && value === '') {
			options.json = true;
			continue;
		}
		if (key === 'churn') {
			const values = value.split(',').map(Number);
			if (values.some((rate) => !Number.isFinite(rate) || rate <= 0 || rate > 100)) {
				throw new Error('--churn expects percentages greater than zero and at most 100');
			}
			options.churn = [...new Set(values)];
			continue;
		}
		if (Object.hasOwn(numeric, key)) {
			const values = numericList(key, value, ...numeric[key]);
			if (key === 'samples' || key === 'warmup') {
				if (values.length !== 1) {
					throw new Error(`--${key} expects one number`);
				}
				options[key] = values[0];
			} else {
				options[key] = values;
			}
			continue;
		}
		if (Object.hasOwn(choices, key)) {
			const values = choose(key, value, choices[key]);
			if (key === 'runtime' && values.length !== 1) {
				throw new Error('--runtime expects one runtime or all');
			}
			options[key] = key === 'runtime' ? values[0] : values;
			continue;
		}
		throw new Error(`Unknown option --${key}`);
	}

	if (options.components.some((count) => count % 2 !== 0)) {
		throw new Error('--components expects even widths of position and velocity pairs');
	}
	return options;
};

export const buildMatrix = ({ counts, archetypes, components, workers, churn, scenarios, modes, loops, layouts, spatial: scenes = spatial, awake = [1, 10] }) => {
	const cases = [];
	const widthScenarios = scenarios.filter((scenario) => scenario !== 'arena' && !spatialScenarios.includes(scenario));
	const selectedSpatialScenarios = scenarios.filter((scenario) => spatialScenarios.includes(scenario));
	const enqueue = (base, mode, workerCount, loop = null, churnPercent = null) => {
		if (modes.includes(mode)) {
			cases.push({ ...base, mode, workers: workerCount, loop, churnPercent });
		}
	};

	const addScenario = (base) => {
		const { scenario, componentCount } = base;
		if (rawScenarios.includes(scenario)) {
			if (loops.includes('raw')) {
				if (scenario === 'grid-pairs' && !isSleepScene(base.payload)) {
					enqueue(base, 'direct', 0, 'raw');
				}
				enqueue(base, 'single', 0, 'raw');
				for (const count of workers) {
					for (const mode of modes) {
						if (mode === 'parallel' || (scenario === 'grid-pairs' && mode === 'partitioned')) {
							enqueue(base, mode, count, 'raw');
						}
					}
				}
			}
			return;
		}
		if (scenario === 'components' || scenario === 'entities' || scenario === 'lookup') {
			for (const rate of churn) {
				if (scenario !== 'components') {
					enqueue(base, 'direct', 0, null, rate);
					continue;
				}
				for (const payload of ['data', 'tag']) {
					const change = { ...base, payload };
					enqueue(change, 'direct', 0, null, rate);
					enqueue(change, 'commands', 0, null, rate);
					for (const count of workers) {
						enqueue(change, 'synced', count, null, rate);
					}
				}
			}
			return;
		}
		if (scenario === 'independent' && componentCount < 4) {
			return;
		}
		for (const loop of loops) {
			if (scenario === 'scan') {
				enqueue(base, 'direct', 0, loop);
			}
			for (const rate of scenario === 'frame' ? churn : [null]) {
				const spec = scenario === 'frame' ? { ...base, payload: 'data' } : base;
				enqueue(spec, 'single', 0, loop, rate);
				for (const count of workers) {
					enqueue(spec, 'pooled', count, loop, rate);
					enqueue(spec, 'parallel', count, loop, rate);
				}
			}
		}
	};

	for (const entityCount of counts) {
		for (const archetypeCount of archetypes) {
			if (archetypeCount > entityCount) {
				continue;
			}
			if (scenarios.includes('arena')) {
				for (const layout of layouts) {
					addScenario({ scenario: 'arena', entityCount, archetypeCount, componentCount: 5, layout });
				}
			}
			if (archetypeCount >= 2) {
				for (const payload of scenes) {
					for (const scenario of selectedSpatialScenarios) {
						const grid = scenario === 'grid-pairs';
						const sleep = isSleepScene(payload);
						if ((grid && payload === 'stable') || (!grid && (payload === 'density' || sleep))) {
							continue;
						}
						for (const layout of layouts) {
						const base = { scenario, entityCount, archetypeCount, componentCount: grid ? 5 : 6, layout, payload };
							if (sleep) {
								for (const awakePercent of awake) {
									addScenario({ ...base, awakePercent });
								}
							} else {
								addScenario(base);
							}
						}
					}
				}
			}
			for (const componentCount of components) {
				for (const scenario of widthScenarios) {
					for (const layout of layouts) {
						addScenario({ scenario, entityCount, archetypeCount, componentCount, layout });
					}
				}
			}
		}
	}
	return cases;
};
