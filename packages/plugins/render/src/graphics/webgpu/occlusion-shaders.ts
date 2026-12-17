/** Reduces full-resolution depth into conservative 8 × 8 tile maxima. */
export const reduceOccluderDepth = /* wgsl */ `
	@group(0) @binding(0) var depth: texture_depth_2d;
	@group(0) @binding(1) var<storage, read_write> tiles: array<f32>;
	var<workgroup> samples: array<f32, 64>;

	@compute @workgroup_size(8, 8)
	fn main(
		@builtin(workgroup_id) tile: vec3u,
		@builtin(global_invocation_id) pixel: vec3u,
		@builtin(local_invocation_index) lane: u32
	) {
		let size = textureDimensions(depth);
		var sample = 1.0;
		if (all(pixel.xy < size)) {
			sample = textureLoad(depth, pixel.xy, 0);
		}
		samples[lane] = sample;
		workgroupBarrier();
		for (var stride = 32u; stride > 0u; stride >>= 1u) {
			if (lane < stride) {
				samples[lane] = max(samples[lane], samples[lane + stride]);
			}
			workgroupBarrier();
		}
		if (lane == 0u) {
			tiles[tile.y * ((size.x + 7u) / 8u) + tile.x] = samples[0];
		}
	}
`;

/** Rewrites instance counts from current-frame occluder depth. */
export const cullOccludedBatches = /* wgsl */ `
	struct Target {
		lowAndCount: vec4f,
		highAndMode: vec4f,
		commandRange: vec4u
	}

	@group(0) @binding(0) var<uniform> viewProjection: mat4x4f;
	@group(0) @binding(1) var<uniform> viewport: vec4u;
	@group(0) @binding(2) var<storage, read> tiles: array<f32>;
	@group(0) @binding(3) var<storage, read> targets: array<Target>;
	@group(0) @binding(4) var<storage, read_write> commands: array<u32>;

	fn hidden(candidate: Target) -> bool {
		var lo = vec2f(1e30);
		var hi = vec2f(-1e30);
		var nearDepth = 1.0;
		for (var corner = 0u; corner < 8u; corner++) {
			let world = select(candidate.lowAndCount.xyz, candidate.highAndMode.xyz,
				(vec3u(corner) & vec3u(1u, 2u, 4u)) != vec3u(0));
			let clip = viewProjection * vec4f(world, 1.0);
			// A box crossing the camera or near plane remains visible.
			if (!(clip.w > 0.00001 && clip.z > -clip.w)) {
				return false;
			}
			let ndc = clip.xyz / clip.w;
			let screen = ndc.xy * vec2f(0.5, -0.5) + 0.5;
			lo = min(lo, screen);
			hi = max(hi, screen);
			nearDepth = min(nearDepth, ndc.z * 0.5 + 0.5);
		}
		if (any(lo >= vec2f(1.0)) || any(hi <= vec2f(0.0))) {
			return false;
		}
		let size = vec2f(viewport.xy);
		let first = vec2u(clamp(lo * size - 1.0, vec2f(0.0), size - 1.0)) / 8u;
		let last = vec2u(clamp(hi * size + 1.0, vec2f(0.0), size - 1.0)) / 8u;
		// Cap the work for large bounds. Any untested region keeps the batch visible.
		let span = last - first + vec2u(1u);
		if (span.x * span.y > 256u) {
			return false;
		}
		for (var y = first.y; y <= last.y; y++) {
			for (var x = first.x; x <= last.x; x++) {
				if (!(nearDepth > tiles[y * viewport.z + x] + 0.0001)) {
					return false;
				}
			}
		}
		return true;
	}

	@compute @workgroup_size(64)
	fn main(@builtin(global_invocation_id) index: vec3u) {
		if (index.x >= arrayLength(&targets)) {
			return;
		}
		let candidate = targets[index.x];
		var count = u32(candidate.lowAndCount.w);
		if (candidate.highAndMode.w == 1.0 || (candidate.highAndMode.w == 0.0 && hidden(candidate))) {
			count = 0u;
		}
		for (var word = candidate.commandRange.x; word < candidate.commandRange.y; word += 5u) {
			commands[word + 1u] = count;
		}
	}
`;
