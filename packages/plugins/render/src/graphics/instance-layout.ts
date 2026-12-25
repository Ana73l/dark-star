/** Optional columns following the separate position stream. Alpha is needed for masks and blending. */
export const InstanceField = { Rotation: 1, Scale: 2, Tint: 4, Alpha: 8, Receiver: 16, Animation: 32 } as const;

/** Each separate format needs at least this many slots in the upload arena. */
export const MIN_SLAB_INSTANCES = 1024;

export interface InstanceLayout {
	readonly mask: number;
	/** Number of floats in the attribute stream per instance. */
	readonly stride: number;
	/** Offsets in floats. A missing column has offset -1. */
	readonly rotation: number;
	readonly scale: number;
	readonly tint: number;
	readonly tintWidth: number;
	readonly receiver: number;
	/** Two palette texel offsets and their interpolation weight. */
	readonly animation: number;
}

/** All producers and consumers use the same offsets, including worker-local copies of the table. */
export const instanceLayouts: readonly InstanceLayout[] = Array.from({ length: InstanceField.Animation * 2 }, (_, mask) => {
	const rotation = mask & InstanceField.Rotation ? 0 : -1;
	let stride = rotation === 0 ? 4 : 0;
	const scale = mask & InstanceField.Scale ? stride : -1;
	if (scale >= 0) {
		stride += 3;
	}
	const tint = mask & InstanceField.Tint ? stride : -1;
	const tintWidth = tint < 0 ? 0 : mask & InstanceField.Alpha ? 4 : 3;
	stride += tintWidth;
	const receiver = mask & InstanceField.Receiver ? stride++ : -1;
	const animation = mask & InstanceField.Animation ? stride : -1;

	if (animation >= 0) {
		stride += 3;
	}

	return { mask, rotation, scale, tint, tintWidth, stride, receiver, animation };
});

export const fullLayout = instanceLayouts[
	InstanceField.Rotation | InstanceField.Scale | InstanceField.Tint | InstanceField.Alpha
];

/** Full attributes used by animated shadow casters and fallback pipelines. */
export const animatedLayout = instanceLayouts[fullLayout.mask | InstanceField.Animation];
