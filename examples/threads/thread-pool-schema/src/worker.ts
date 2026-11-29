import { expose } from '@dark-star/threads';
import { assert } from '@dark-star/misc';

import {
	createDataView,
	createProgressView,
	processRange,
	type WorkerInitPayload
} from './common';

let dataView: DataView | null = null;
let progressView: Uint32Array | null = null;
let recordCount = 0;

const init = (payload: WorkerInitPayload): void => {
	dataView = createDataView(payload.buffer, payload.layout);
	progressView = createProgressView(payload.buffer, payload.layout);
	recordCount = payload.recordCount;
};

const processChunk = (start: number, end: number, chunkIndex: number): void => {
	assert(dataView, 'Worker not initialized');
	assert(progressView, 'Worker not initialized');
	assert(start >= 0 && end <= recordCount, 'Worker range out of bounds');

	processRange(dataView, start, end, progressView, chunkIndex);
};

export default expose({
	init,
	processRange: processChunk
});
