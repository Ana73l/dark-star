import { system, write } from '../packages/ecs/dist/esm/index.js';

const runSlabs = (grid, ranges, index, run) => {
	const end = ranges[index * 2 + 1];
	for (let slab = ranges[index * 2]; slab < end; slab++) {
		run(grid, slab);
	}
};

// Slot zero is the calling-thread fallback. Active worker ranges start at slot one.
const planSlabs = (ranges, weights, total, capacity, jobsNeeded) => {
	const slabs = weights.length;
	const wanted = Math.min(slabs, capacity - 1, jobsNeeded);
	let active = 0;
	ranges[0] = 0;
	ranges[1] = wanted > 1 ? 0 : slabs;
	if (wanted === slabs && wanted > 1) {
		for (let slab = 0; slab < slabs; slab++) {
			ranges[slab * 2 + 2] = slab;
			ranges[slab * 2 + 3] = slab + 1;
		}
		return slabs;
	}

	if (wanted > 1) {
		let start = 0;
		let load = 0;
		let remaining = total;
		for (let slab = 0; slab < slabs - 1 && active < wanted - 1; slab++) {
			load += weights[slab];
			const target = remaining / (wanted - active);
			if (load === 0 || load >= remaining || 2 * load + weights[slab + 1] < 2 * target) {
				continue;
			}
			active++;
			ranges[active * 2] = start;
			ranges[active * 2 + 1] = slab + 1;
			start = slab + 1;
			remaining -= load;
			load = 0;
		}
		active++;
		ranges[active * 2] = start;
		ranges[active * 2 + 1] = slabs;
	}
	return active;
};

export const makeSlabPhase = (Grid, Sleep, rangeKey, capacity, run, prerequisites) => {
	const jobs = Array.from({ length: capacity }, (_, index) => {
		const access = {
			mainThreadOnly: false,
			conflictsWith: (other) => other === access || other === Grid || other === Sleep,
			resolve: (world) => world.resources.get(Grid)
		};
		return system([access], (grid) => runSlabs(grid, grid[rangeKey], index, run)).after(...prerequisites);
	});
	jobs[0].forceOnMainThread();
	let enabled = capacity - 1;
	return {
		systems: [...jobs.slice(1), jobs[0]],
		plan(controls, grid, weights, total, jobsNeeded) {
			const active = planSlabs(grid[rangeKey], weights, total, capacity, jobsNeeded);
			for (let index = enabled + 1; index <= active; index++) {
				controls.enable(jobs[index]);
			}
			for (let index = active + 1; index <= enabled; index++) {
				controls.disable(jobs[index]);
			}
			enabled = active;
		}
	};
};

export const makePartitionedSlabPhase = (Grid, _Sleep, rangeKey, capacity, run, prerequisites) => {
	const countIndex = rangeKey === 'packRanges' ? 0 : 1;
	let collection;
	const Partitions = Grid.partition((grid) => {
		if (!collection) {
			const regions = Array.from({ length: capacity }, (_, index) => () => runSlabs(grid, grid[rangeKey], index, run));
			collection = {
				get length() {
					return grid.jobCounts[countIndex] || 1;
				},
				at(index) {
					return regions[index + Number(grid.jobCounts[countIndex] > 0)];
				}
			};
		}
		return collection;
	});
	return {
		systems: [system([write(Partitions)], (runRegion) => runRegion()).after(...prerequisites).parallel()],
		plan(_controls, grid, weights, total, jobsNeeded) {
			grid.jobCounts[countIndex] = planSlabs(grid[rangeKey], weights, total, capacity, jobsNeeded);
		}
	};
};
