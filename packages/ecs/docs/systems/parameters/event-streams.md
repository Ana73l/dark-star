# Event streams

An **event stream parameter** gives a system access to the records for one registered event type. In a race, one system can publish a completed lap and several other systems can use it to update the standings, record a replay, or play a sound.

## Read events in batches

Declare the payload with `event()` and register the event with the world. The following system passes `read(LapCompleted)` and scans the published lap times to update the fastest time. Initialize `FastestLap` with `{ milliseconds: 0 }` so the first completed lap sets the record.

```js
import { event, read, singleton, system, u32, write } from '@dark-star/ecs';

const LapCompleted = event({ milliseconds: u32 });
const FastestLap = singleton({ milliseconds: u32 });

const recordFastestLap = system([read(LapCompleted), write(FastestLap)], (laps, fastest) => {
	for (const [count, batch] of laps) {
		for (let row = 0; row < count; row++) {
			const time = Number(batch.milliseconds[row]);
			if (fastest.milliseconds === 0 || time < fastest.milliseconds) {
				fastest.milliseconds = time;
			}
		}
	}
});
```

Use `laps.count` when only the number of visible records is needed. Use `laps.get(index)` to read a specific record. Copy fields that need to outlive the callback because the stream can reuse its storage.

## Emit and clear events

A producer declares `write(LapCompleted)` and calls `laps.emit({ milliseconds })`. Use write access for `clear()` as well. A bare event parameter declares write access. Workers publish their events before the next stage begins, so order a reader after the producer when it needs those events on the same tick.

Records remain visible until a writer clears the stream. To handle each record once, give one system responsibility for clearing old records and order it before the producers. See [Events and event streams](../../events.md).
