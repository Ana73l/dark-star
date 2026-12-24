import type { ModelAsset } from '../model';
import type { DirectionalShadows } from '../shadows/directional-shadows';

import { InstanceDraws, type InstanceArena } from './instance-arena';

/** Separate allocations let moving instances change without repacking fixed casters. */
export class ShadowDraws<Buffer, Model> {
	public readonly layers: InstanceDraws<Buffer, Model>[] = [];
	public readonly size: number;
	public readonly count: number;

	public constructor(
		shadows: DirectionalShadows,
		private readonly arena: InstanceArena<Buffer>
	) {
		this.size = shadows.size;
		this.count = shadows.cascades.length;
		for (let i = 0; i < this.count * 2; i++) {
			this.layers.push(new InstanceDraws());
		}
	}

	public matches(shadows: DirectionalShadows): boolean {
		return this.size === shadows.size && this.count === shadows.cascades.length;
	}

	public release(asset: ModelAsset): void {
		for (const layer of this.layers) {
			layer.release(asset, this.arena);
		}
	}

	public clear(): void {
		for (const layer of this.layers) {
			layer.clear(this.arena);
		}
	}
}
