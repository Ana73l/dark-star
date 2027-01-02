import { ViewUniformOffset } from '../src/graphics/frame';
import { GpuParticleOrder, ParticleOrderView } from '../src/graphics/webgpu/particle-order';
import { MAX_PAGE_CAPACITY, PARTICLE_FLOATS } from '../src/particles/page';

// Read the test output only. Production keeps both the keys and records on the device.
export const verifyParticleOrder = async () => {
	const adapter = await navigator.gpu.requestAdapter();
	const device = await adapter.requestDevice();
	device.pushErrorScope('validation');

	const sorter = new GpuParticleOrder(device);
	const views = [new ParticleOrderView(), new ParticleOrderView()];
	const allocations = {
		queue: device.queue,
		createBuffer: (options) =>
			device.createBuffer({ ...options, usage: options.usage | GPUBufferUsage.COPY_SRC })
	};
	const camera = { view: new Float32Array(ViewUniformOffset.Ray + 4), layers: 1 };
	const program = { stateful: false, layer: { acceleration: [0, 0, 2] } };
	const capacity = MAX_PAGE_CAPACITY;
	const extra = 433;
	const pairBytes = 2 * Uint32Array.BYTES_PER_ELEMENT;
	const rows = new Float32Array((capacity + extra) * PARTICLE_FLOATS);
	const instances = device.createBuffer({
		size: rows.byteLength,
		usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
	});
	const readback = device.createBuffer({
		size: (capacity + extra) * pairBytes * views.length,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
	});

	for (let row = 0, length = capacity + extra; row < length; row++) {
		const k = row * PARTICLE_FLOATS;
		rows[k + 2] = ((row * 37) % 521) - 260;
		rows[k + 6] = (row % 7) - 3;
		rows[k + 7] = row % 137 === 0 ? 0.25 : 4;
	}

	device.queue.writeBuffer(instances, 0, rows);

	const first = { first: 0, epoch: 0, mask: 1, storage: { instances, offset: 0 }, program };
	const second = {
		...first,
		first: 3,
		epoch: 0.5,
		end: extra,
		storage: { instances, offset: capacity }
	};

	try {
		// Cross the workgroup cutoff in both directions and reuse the large scratch
		// buffers for smaller counts. The masked page must consume no output indices.
		for (const count of [1, 256, 257, 4097, capacity + extra - second.first, 47, 300]) {
			first.end = Math.min(capacity, count);

			const pages = [first, { ...first, mask: 2 }];

			if (count > capacity) {
				pages.push(second);
			}

			program.stateful = count === 4097;

			for (const [index, order] of views.entries()) {
				camera.view[ViewUniformOffset.Ray + 2] = index ? -1 : 1;
				order.prepare(allocations, pages, 0, pages.length, camera, 1);

				if (order.count !== count) {
					throw new Error('Particle order included a masked range');
				}
			}

			const encoder = device.createCommandEncoder();
			const pass = encoder.beginComputePass();
			sorter.sort(pass, views);
			pass.end();

			// A second view can reuse the radix scratch, but both results must
			// remain available to their vertex shaders after the compute pass.
			const bytes = count * pairBytes;

			for (const [index, order] of views.entries()) {
				encoder.copyBufferToBuffer(order.pairs, 0, readback, index * bytes, bytes);
			}

			device.queue.submit([encoder.finish()]);
			await readback.mapAsync(GPUMapMode.READ);

			const result = new Uint32Array(readback.getMappedRange());
			const expected = [];

			for (let i = 0; i < count; i++) {
				const k = (i < capacity ? i : i + second.first) * PARTICLE_FLOATS;
				const age = i < capacity ? 1 : 0.5;
				const travel = program.stateful ? 0 : age * (rows[k + 6] + age);

				expected.push({
					index: i,
					depth: rows[k + 2] + travel,
					expired: age >= rows[k + 7]
				});
			}

			for (const index of views.keys()) {
				const direction = index ? -1 : 1;

				expected.sort((a, b) => {
					if (a.expired || b.expired) {
						return Number(a.expired) - Number(b.expired) || a.index - b.index;
					}

					return direction * (b.depth - a.depth) || a.index - b.index;
				});

				for (let i = 0; i < count; i++) {
					const address = result[(index * count + i) * 2 + 1];

					if (address !== expected[i].index) {
						throw new Error(
							`View ${index}, particle ${i}/${count} got ${address}, expected ${expected[i].index}`
						);
					}
				}
			}

			readback.unmap();
		}

		const error = await device.popErrorScope();

		if (error) {
			throw new Error(error.message);
		}
	} finally {
		for (const order of views) {
			order[Symbol.dispose]();
		}

		sorter[Symbol.dispose]();
		instances.destroy();
		readback.destroy();
		device.destroy();
	}
};
