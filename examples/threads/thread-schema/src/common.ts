import { createMutableSchemaViewClassSoA, float32, uint32 } from '@dark-star/schema';
import type { SoAContainer } from '@dark-star/schema';

const Telemetry = {
	id: uint32,
	latencyMs: float32,
	cpuLoad: float32
};

export const TelemetryView = createMutableSchemaViewClassSoA(Telemetry);

export type TelemetryArrays = SoAContainer<typeof Telemetry>;

export const createTelemetryArrays = (count: number): TelemetryArrays => {
	const arrays = {
		id: new Uint32Array(count),
		latencyMs: new Float32Array(count),
		cpuLoad: new Float32Array(count)
	} as TelemetryArrays;

	const view = new TelemetryView(arrays, 0);
	for (let i = 0; i < count; i++) {
		view.__index = i;
		view.id = i;
		view.latencyMs = 8 + Math.random() * 48;
		view.cpuLoad = Math.min(1, Math.random() * 1.1);
	}

	return arrays;
};

export const analyzeTelemetry = (
	arrays: TelemetryArrays,
	count: number,
	passes: number,
	spinMs: number
): { avgLatency: number; peakCpu: number } => {
	const view = new TelemetryView(arrays, 0);
	let totalLatency = 0;
	let peakCpu = 0;

	for (let pass = 0; pass < passes; pass++) {
		for (let i = 0; i < count; i++) {
			view.__index = i;
			totalLatency += view.latencyMs;
			if (view.cpuLoad > peakCpu) {
				peakCpu = view.cpuLoad;
			}
		}
	}

	if (spinMs > 0) {
		const end = performance.now() + spinMs;
		while (performance.now() < end) {
			// Intentional busy loop to simulate heavy CPU work.
		}
	}

	return {
		avgLatency: totalLatency / (count * passes),
		peakCpu
	};
};
