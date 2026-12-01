# Resources

A **resource parameter** supplies an application object created and managed by the world. Use a resource for something with its own methods or storage, such as a renderer, spatial grid, or cache. Systems using the same resource on a thread receive the same instance.

## Receive a resource instance

A telemetry system can reuse a formatter instead of creating one each time it reports a speed. Declare the formatter with `resource()` and register it with the world. Use `read()` because the system only calls its formatting method.

```js
import { f32, read, resource, singleton, system } from '@dark-star/ecs';

const Telemetry = singleton({ speed: f32 });
const SpeedFormatter = resource(() => new Intl.NumberFormat('en', { maximumFractionDigits: 1 }));

const reportSpeed = system([read(Telemetry), read(SpeedFormatter)], (telemetry, formatter) => {
	console.log(`Speed: ${formatter.format(telemetry.speed)} m/s`);
});
```

Use `write(Resource)` when the system changes the object or data the object owns. A bare resource parameter also declares write access. The scheduler uses the access mode to separate a writer from other users of the same resource, so call methods that match the access declared by the system.

## Choose where it can run

Resources keep a system on the main thread by default. Set `mainThreadOnly: false` when the factory and its dependencies can run on workers. Each participating thread creates its own instance. To share mutable state, give those instances access to shared storage and use change hooks to publish updates such as a replacement buffer. See [Resources](../../resources.md).

To give a system just one region of a resource per call, pass a [resource partition](resource-partitions.md).
