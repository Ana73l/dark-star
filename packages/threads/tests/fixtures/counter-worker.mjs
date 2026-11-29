import { parentPort } from 'node:worker_threads';

if (!parentPort) {
	throw new Error('Worker parentPort missing');
}

class Counter {
	#count = 0;

	inc() {
		this.#count += 1;
		return this.#count;
	}
}

let lastBuffer = null;

const makeBuffer = (size = 8) => {
	const buffer = new ArrayBuffer(size);
	const view = new Uint8Array(buffer);
	view[0] = 42;
	lastBuffer = buffer;
	return { value: buffer, transfer: [buffer] };
};

const wasDetached = () => {
	if (!lastBuffer) {
		return false;
	}
	return lastBuffer.byteLength === 0;
};

const api = Object.assign(new Counter(), {
	makeBuffer,
	wasDetached,
	exit: () => process.exit(0)
});

const isTransferResult = (value) => {
	if (!value || typeof value !== 'object') {
		return false;
	}
	return Array.isArray(value.transfer) && Object.prototype.hasOwnProperty.call(value, 'value');
};

const serializeError = (error) => {
	if (error instanceof Error) {
		return {
			name: error.name,
			message: error.message,
			stack: error.stack
		};
	}

	return { message: String(error) };
};

parentPort.on('message', async (request) => {
	if (!request || typeof request !== 'object') {
		return;
	}

	const { id, method, args } = request;
	if (typeof id !== 'number' || typeof method !== 'string' || !Array.isArray(args)) {
		return;
	}

	const handler = api[method];
	if (typeof handler !== 'function') {
		parentPort.postMessage({ id, ok: false, error: serializeError(`Unknown method: ${method}`) });
		return;
	}

	try {
		const result = await Reflect.apply(handler, api, args);
		if (isTransferResult(result)) {
			parentPort.postMessage({ id, ok: true, value: result.value }, result.transfer);
			return;
		}
		parentPort.postMessage({ id, ok: true, value: result });
	} catch (error) {
		parentPort.postMessage({ id, ok: false, error: serializeError(error) });
	}
});
