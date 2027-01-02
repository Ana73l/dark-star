import type { ViewFrame } from '../graphics/frame';
import type { SpriteView } from '../scene/sprite-batches';

import { ALL_LAYERS } from './emission';
import { cameraFeatures } from './features';
import type { ParticlePage } from './page';
import type { ParticleRuntime } from './runtime';
import { ParticleUniforms } from './uniforms';
import type { ParticleSurface } from './visual';

/**
 * @internal
 *
 * Finds the exclusive end of the sorted group starting at the given page.
 *
 * @remarks
 * World-space emitters with different masks can share a depth order after camera filtering. A
 * different program or local transform requires a separate draw.
 */
export const orderedEnd = (pages: readonly ParticlePage[], start: number): number => {
	const { program, local } = pages[start];
	const length = pages.length;
	let end = start + 1;

	while (
		end < length &&
		pages[end].program === program &&
		pages[end].local === local &&
		pages[end].sorted
	) {
		end++;
	}

	return end;
};

/**
 * @internal
 *
 * A backend mesh is shared by all pages and owners using its surface.
 */
export interface ParticleGeometry<T> extends Disposable {
	readonly vertices: T;
	readonly indices?: T;
	refs: number;
}

/**
 * @internal
 *
 * Owns a page's instance buffer and its references to shared mesh geometry.
 *
 * @remarks
 * A surface can be visible on several pages at once. Disposing a page releases its instances
 * immediately, while the last page using a surface also releases the cached geometry.
 */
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

	protected readonly uniforms = new ParticleUniforms();
	protected readonly geometry = new WeakMap<ParticleSurface, ParticleGeometry<T>>();

	protected camera = 0;
	protected runtime?: ParticleRuntime;

	/**
	 * Filters pages for a single camera and submits the layers in their configured order.
	 *
	 * @remarks
	 * Planar pages use the sprite projection. Spatial pages can opt into a shared depth order
	 * across multiple pages, so the backend processes those pages as a group.
	 */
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

	/** Uploads a mesh surface the first time a visible page needs it. */
	protected abstract createGeometry(
		vertices: Float32Array<ArrayBuffer>,
		indices?: Uint32Array<ArrayBuffer>
	): ParticleGeometry<T>;

	/** Draws a contiguous range of instances for one sprite or mesh surface. */
	protected abstract submit(
		context: Context,
		page: ParticlePage,
		instances: T,
		first: number,
		count: number,
		surface: ParticleSurface,
		mesh?: ParticleGeometry<T>
	): void;

	/**
	 * Submits each surface for the requested range and retains its geometry on first use.
	 *
	 * @remarks
	 * Sprite quads are generated in the vertex shader. Mesh surfaces share their uploaded
	 * vertex and index buffers across all pages that reference the same surface.
	 */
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
