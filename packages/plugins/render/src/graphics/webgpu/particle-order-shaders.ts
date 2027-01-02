import { MAX_PAGE_CAPACITY, PARTICLE_ROW_BITS } from '../../particles/page';

/**
 * @internal
 *
 * Each workgroup handles eight 32-bit masks for each four-bit digit.
 */
export const ORDER_GROUP = 256;
export const DIGIT_BITS = 4;
export const DIGITS = 1 << DIGIT_BITS;
export const KEY_BITS = 32;

// One page holds at most 65,536 records. Keep the range and row together so
// vertex fetch can recover the page clock without searching the ranges again.
const ROW_MASK = MAX_PAGE_CAPACITY - 1;
const WORD_BITS = 32;
const WORDS = ORDER_GROUP / WORD_BITS;

/**
 * @internal
 *
 * Matches the launch record shared by compute updates and ordered vertex fetches.
 *
 * @remarks
 * The last four words travel as unsigned integers so copying a record preserves the packed
 * tint bit pattern.
 */
export const particleRecord = /* wgsl */ `
struct Record {
	position: vec4f,
	velocity: vec4f,
	appearance: vec4u
}
`;

const ranges = /* wgsl */ `
struct PageRange {
	offset: u32,
	first: u32,
	end: u32,
	time: f32
}

struct CameraOrder {
	ray: vec4f,
	count: u32,
	groups: u32,
	pages: u32,
	stateful: u32,
	ranges: array<PageRange>
}
`;

/**
 * @internal
 *
 * Resolve the sorted instance directly against the layer's persistent record buffer.
 */
export const orderedBindings = /* wgsl */ `
${particleRecord}
${ranges}
@group(0) @binding(4) var<storage, read> records: array<Record>;
@group(0) @binding(5) var<storage, read> order: array<vec2u>;
@group(0) @binding(6) var<storage, read> cameraOrder: CameraOrder;
`;

/**
 * @internal
 *
 * Resolves the sorted page and row for this instance and rebases its birth time to the view
 * clock.
 */
export const orderedAttributes = /* wgsl */ `
	let address = order[instance].y;
	let page = cameraOrder.ranges[address >> ${PARTICLE_ROW_BITS}u];
	let record = records[page.offset + (address & ${ROW_MASK}u)];
	let birth = record.position;
	let velocity = record.velocity;
	let spin = bitcast<vec3f>(record.appearance.xyz);
	let tint = unpack4x8unorm(record.appearance.w);
`;

/**
 * @internal
 *
 * Project centers after the motion pass. Analytic layers evaluate the same
 * ballistic trajectory as the vertex shader. Map signed IEEE depth to ascending
 * unsigned keys with the farthest center first. Equal keys retain submission order.
 * A small layer fits in shared memory and needs only a single dispatch.
 */
export const projectParticles = /* wgsl */ `
${particleRecord}
${ranges}
@group(0) @binding(0) var<storage, read> camera: CameraOrder;
@group(0) @binding(1) var<storage, read> records: array<Record>;
@group(0) @binding(2) var<storage, read_write> pairs: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> bins: array<u32>;

fn project(index: u32) -> vec2u {
	var lo = 0u;
	var hi = camera.pages;

	while (lo + 1u < hi) {
		let mid = (lo + hi) >> 1u;

		if (index < camera.ranges[mid].first) {
			hi = mid;
		} else {
			lo = mid;
		}
	}

	let page = camera.ranges[lo];
	let row = index - page.first;
	let particle = records[page.offset + row];
	let age = max(0.0, page.time - particle.position.w);
	var depth = dot(camera.ray.xyz, particle.position.xyz);

	if (camera.stateful == 0u) {
		let speed = dot(camera.ray.xyz, particle.velocity.xyz);
		depth += age * (speed + age * camera.ray.w);
	}

	let bits = bitcast<u32>(select(depth, 0.0, depth == 0.0));
	let key = bits ^ select(0x7fffffffu, 0u, (bits & 0x80000000u) != 0u);
	return vec2u(select(key, 0xffffffffu, age >= particle.velocity.w), (lo << ${PARTICLE_ROW_BITS}u) | row);
}

var<workgroup> keys: array<u32, ${ORDER_GROUP}>;

@compute @workgroup_size(${ORDER_GROUP})
fn small(@builtin(local_invocation_index) lane: u32) {
	var pair = vec2u(0u);

	if (lane < camera.count) {
		pair = project(lane);
		keys[lane] = pair.x;
	}
	workgroupBarrier();

	if (lane >= camera.count) {
		return;
	}

	var rank = 0u;

	for (var i = 0u; i < camera.count; i++) {
		let other = keys[i];
		rank += u32(other < pair.x || (other == pair.x && i < lane));
	}
	pairs[rank] = pair;
}

@compute @workgroup_size(${ORDER_GROUP})
fn generate(@builtin(global_invocation_id) id: vec3u) {
	let binCount = camera.groups * ${DIGITS}u;

	if (id.x * ${ORDER_GROUP}u < binCount) {
		bins[binCount + id.x] = 0u;
	}

	if (id.x < camera.count) {
		pairs[id.x] = project(id.x);
	}
}
`;

/**
 * @internal
 *
 * Stable least-significant-digit radix sort. Histograms are digit-major so one
 * exclusive scan gives both the digit base and each workgroup's starting slot.
 * The tail of the buffer holds one total per scan block. Separate dispatches
 * supply the device-wide barriers without spinning on another workgroup.
 */
export const sortParticles = /* wgsl */ `
${ranges}
@group(0) @binding(0) var<storage, read> camera: CameraOrder;
@group(0) @binding(1) var<storage, read> source: array<vec2u>;
@group(0) @binding(2) var<storage, read_write> targetPairs: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> bins: array<atomic<u32>>;
@group(1) @binding(0) var<uniform> shift: u32;

const width = ${ORDER_GROUP}u;
const digits = ${DIGITS}u;
var<workgroup> counts: array<atomic<u32>, ${DIGITS}>;
var<workgroup> sums: array<u32, ${ORDER_GROUP * 2}>;
var<workgroup> previous: atomic<u32>;
var<workgroup> masks: array<atomic<u32>, ${DIGITS * WORDS}>;

@compute @workgroup_size(${ORDER_GROUP})
fn histogram(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
	if (id.x < camera.count) {
		let digit = (source[id.x].x >> shift) & (digits - 1u);
		atomicAdd(&counts[digit], 1u);
	}
	workgroupBarrier();

	if (lane < digits) {
		let bin = lane * camera.groups + id.x / width;
		let count = atomicLoad(&counts[lane]);
		atomicStore(&bins[bin], count);

		if (count > 0u) {
			atomicAdd(&bins[camera.groups * digits + bin / width], count);
		}
	}
}

@compute @workgroup_size(${ORDER_GROUP})
fn scan(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
	let size = camera.groups * digits;
	let block = id.x / width;

	for (var i = lane; i < block; i += width) {
		atomicAdd(&previous, atomicLoad(&bins[size + i]));
	}

	var value = 0u;

	if (id.x < size) {
		value = atomicLoad(&bins[id.x]);
	}

	var base = 0u;
	sums[lane] = value;

	for (var stride = 1u; stride < width; stride <<= 1u) {
		workgroupBarrier();

		if (lane >= stride) {
			value += sums[base + lane - stride];
		}
		base = width - base;
		sums[base + lane] = value;
	}
	workgroupBarrier();

	if (id.x < size) {
		var start = atomicLoad(&previous);

		if (lane > 0u) {
			start += sums[base + lane - 1u];
		}
		atomicStore(&bins[id.x], start);
	}
}

// A bit per input lane gives a stable rank within the group. Atomic append
// counters alone would scramble equal depths and invalidate previous digits.
@compute @workgroup_size(${ORDER_GROUP})
fn scatter(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
	let size = camera.groups * digits;

	if (id.x * width < size) {
		atomicStore(&bins[size + id.x], 0u);
	}

	var pair = vec2u(0u);
	var digit = 0u;
	let word = lane / ${WORD_BITS}u;
	let bit = 1u << (lane % ${WORD_BITS}u);

	if (id.x < camera.count) {
		pair = source[id.x];
		digit = (pair.x >> shift) & (digits - 1u);
		atomicOr(&masks[digit * ${WORDS}u + word], bit);
	}
	workgroupBarrier();

	if (id.x >= camera.count) {
		return;
	}

	let start = digit * ${WORDS}u;
	var rank = countOneBits(atomicLoad(&masks[start + word]) & (bit - 1u));

	for (var i = 0u; i < word; i++) {
		rank += countOneBits(atomicLoad(&masks[start + i]));
	}

	let offset = atomicLoad(&bins[digit * camera.groups + id.x / width]);
	targetPairs[offset + rank] = pair;
}
`;
