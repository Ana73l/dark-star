import { expose } from '@dark-star/threads';

import { analyzeTelemetry } from './common';
import type { TelemetryArrays } from './common';

const analyze = (
    idBuffer: ArrayBufferLike,
    latencyBuffer: ArrayBufferLike,
    cpuBuffer: ArrayBufferLike,
    count: number,
    passes: number,
    spinMs: number
): { avgLatency: number; peakCpu: number } => {
    const arrays: TelemetryArrays = {
        id: new Uint32Array(idBuffer),
        latencyMs: new Float32Array(latencyBuffer),
        cpuLoad: new Float32Array(cpuBuffer)
    } as TelemetryArrays;

    return analyzeTelemetry(arrays, count, passes, spinMs);
};

export default expose({
    analyze
});
