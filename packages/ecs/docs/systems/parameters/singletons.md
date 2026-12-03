# Singletons

A **singleton parameter** gives a system a view of one schema-backed value in the world. Use it for simulation-wide settings or counters, such as a production rate and the number of items produced so far.

## Read settings and update a counter

Declare each value with `singleton()`. Register `ProductionRules` with an initial `itemsPerTick` and `FactoryTotals` with an initial `produced` count. The system reads the rules and updates the total through the two views it receives.

```js
import { read, singleton, system, u32, write } from '@dark-star/ecs';

const ProductionRules = singleton({ itemsPerTick: u32 });
const FactoryTotals = singleton({ produced: u32 });

const recordProduction = system([read(ProductionRules), write(FactoryTotals)], (rules, totals) => {
	totals.produced += rules.itemsPerTick;
});
```

Pass the singleton to `read()` or `write()` directly. A query system can also use `[read(ProductionRules)]` to give every batch the same rules. See [Configure the builder](../../world.md#configure-the-builder) for registration with initial values and [Built-in singletons](../../world.md#built-in-singletons) for what the world provides automatically.

## Share a singleton across jobs

Workers can read the same singleton in a parallel system. A writable singleton gives every job access to the same fields, so a query system that writes to one runs as a single job. For counters that jobs can update independently by region, use a [resource partition](resource-partitions.md).
