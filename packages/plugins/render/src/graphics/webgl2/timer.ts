/** @internal Reuses one elapsed-time query and skips sampling while its result is pending. */
export class GlTimer implements Disposable {
	public milliseconds?: number;

	readonly #extension;
	readonly #query;
	#pending = false;

	public constructor(private readonly gl: WebGL2RenderingContext) {
		this.#extension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
		this.#query = this.#extension && gl.createQuery();
	}

	public begin(): void {
		const { gl } = this;
		const query = this.#query;
		if (!query) {
			return;
		}

		if (this.#pending) {
			if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
				return;
			}

			if (!gl.getParameter(this.#extension.GPU_DISJOINT_EXT)) {
				this.milliseconds = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
			}
			this.#pending = false;
		}
		gl.beginQuery(this.#extension.TIME_ELAPSED_EXT, query);
	}

	public end(): void {
		if (this.#query && !this.#pending) {
			this.gl.endQuery(this.#extension.TIME_ELAPSED_EXT);
			this.#pending = true;
		}
	}

	public [Symbol.dispose](): void {
		if (this.#query) {
			this.gl.deleteQuery(this.#query);
		}
	}
}
