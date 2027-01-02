import type { ViewFrame } from '../graphics/frame';
import type { SpriteView } from '../scene/sprite-batches';

import { ALL_LAYERS } from './emission';
import { cameraFeatures } from './features';
import type { ParticlePage } from './page';
import type { ParticleRuntime } from './runtime';
import { ParticleUniforms } from './uniforms';
import type { ParticleSurface } from './visual';

/** @internal World emitters with different masks share a depth order after camera filtering. */
export const orderedEnd = (pages: readonly ParticlePage[], start: number): number => {
	const { program, local } = pages[start];
	let end = start + 1;
	while (
		end < pages.length &&
		pages[end].program === program &&
		pages[end].local === local &&
		pages[end].sorted
	) {
		end++;
	}
	return end;
};

/** @internal A backend mesh is shared by all pages and owners using its surface. */
export interface ParticleGeometry<T> extends Disposable {
	readonly vertices: T;
	readonly indices?: T;
	refs: number;
}

/** @internal Device buffers are released with their owning page, including idle and unloaded layers. */
export class PageStorage<T> implements Disposable {
	public readonly geometry: (ParticleGeometry<T> | undefined)[] = [];
	public instances: T;

	readonly #cache: WeakMap<ParticleSurface, ParticleGeometry<T>>;
	readonly #surfaces: readonly ParticleSurface[];
	readonly #release: (buffer: T) => void;

	public constructor(
		instances: T,
		cache: WeakMap<ParticleSurface, ParticleGeometry<T>>,
		surfaces: readonly ParticleSurface[],
		release: (buffer: T) => void
	) {
		this.instances = instances;
		this.#cache = cache;
		this.#surfaces = surfaces;
		this.#release = release;
	}

	public [Symbol.dispose](): void {
		this.#release(this.instances);
		for (let i = 0, length = this.geometry.length; i < length; i++) {
			const geometry = this.geometry[i];
			if (geometry && --geometry.refs === 0) {
				this.#cache.delete(this.#surfaces[i]);
				geometry[Symbol.dispose]();
			}
		}
	}
}

/**
 * @internal
 *
 * Both devices use the same camera filtering, projected transforms and layer
 * order. A page may be visible to multiple cameras but only advances once.
 */
export abstract class ParticlePass<T, Context> {
	public hasFlat = false;
	public hasSpatial = false;
	public hasSoft = false;
	protected camera = 0;

	protected readonly uniforms = new ParticleUniforms();
	protected readonly geometry = new WeakMap<ParticleSurface, ParticleGeometry<T>>();
	protected runtime?: ParticleRuntime;

	public draw(context: Context, view: ViewFrame | SpriteView): void {
		const runtime = this.runtime;
		if (!runtime) {
			return;
		}
		const flat = 'span' in view;
		this.camera = flat ? 0 : cameraFeatures(view);
		if (flat) {
			this.uniforms.orthographic(view);
		} else {
			this.uniforms.camera(view);
		}
		const layers = view.layers ?? ALL_LAYERS;
		const pages = runtime.pages;
		for (let i = 0, length = pages.length; i < length; i++) {
			const page = pages[i];
			if (page.sorted && !flat) {
				const end = orderedEnd(pages, i);
				if (!page.local?.hidden) {
					this.drawOrdered(context, view, runtime, i, end);
				}
				i = end - 1;
				continue;
			}
			if (
				flat !== page.flat ||
				page.local?.hidden ||
				!(layers & (page.local?.mask ?? page.mask))
			) {
				continue;
			}
			if (
				flat
					? !page.visible2(this.uniforms.data)
					: view.planes && !page.visible(view.planes)
			) {
				continue;
			}
			this.uniforms.layer(page, runtime);
			this.submitPage(
				context,
				page,
				(page.storage as PageStorage<T>).instances,
				page.first,
				page.end - page.first
			);
		}
	}

	/** Draw a layer in camera depth order, including particles born on different pages. */
	protected abstract drawOrdered(
		context: Context,
		view: ViewFrame,
		runtime: ParticleRuntime,
		start: number,
		end: number
	): void;

	protected abstract createGeometry(
		vertices: Float32Array<ArrayBuffer>,
		indices?: Uint32Array<ArrayBuffer>
	): ParticleGeometry<T>;

	protected abstract submit(
		context: Context,
		page: ParticlePage,
		instances: T,
		first: number,
		count: number,
		surface: ParticleSurface,
		mesh?: ParticleGeometry<T>
	): void;

	protected submitPage(
		context: Context,
		page: ParticlePage,
		instances: T,
		first: number,
		count: number
	): void {
		const storage = page.storage as PageStorage<T>;
		const surfaces = page.program.surfaces;
		for (let j = 0, total = surfaces.length; j < total; j++) {
			const surface = surfaces[j];
			let mesh = storage.geometry[j];
			if (surface.vertices && !mesh) {
				mesh = this.geometry.get(surface);
				if (!mesh) {
					mesh = this.createGeometry(surface.vertices, surface.indices);
					this.geometry.set(surface, mesh);
				}
				storage.geometry[j] = mesh;
				mesh.refs++;
			}
			this.uniforms.surface(surface);
			this.submit(context, page, instances, first, count, surface, mesh);
		}
	}
}
