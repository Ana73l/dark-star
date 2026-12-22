import { assert } from '@dark-star/ecs';

/**
 * Reusable structure-of-arrays storage for spatial matches grouped by ECS page.
 *
 * @remarks Each matching table and page pair appears once. Entirely matching
 * pages are represented by a single entry with a nonzero `wholePages` flag,
 * without enumerating their rows. For a partially matching page `i`, the
 * unique physical row indices occupy `rows[offsets[i]..offsets[i + 1])`.
 * A whole page has equal adjacent offsets. Pages without matches are omitted.
 *
 * The first `count` entries of the page columns and the first `rowCount`
 * entries of the row column are active. The trailing offset at `count`
 * equals `rowCount`. Backends may return pages and partial rows in any order.
 * The membership revision of each page is captured when its indexed rows are
 * published. Consumers can supply it to the ECS query's `getPage()` method
 * to reject stale physical row references after structural changes.
 *
 * Spatial structures reuse a thread-local buffer by default. Supply an
 * independent destination when results must survive another page query.
 * Initial capacities are optional and grow on demand. Dispose the buffer
 * to release its retained storage.
 */
export class SpatialPageResultBuffer implements Disposable {
	/** Number of valid entries in the page columns. */
	public count = 0;
	/** Number of explicit physical row indices stored for partially matching pages. */
	public rowCount = 0;
	/** Revision of the published spatial index used by the query. */
	public revision = 0;
	/** World-local table IDs, one per matching page. */
	public tableIds: Uint32Array;
	/** IDs of matching pages within their tables. */
	public pageIds: Uint32Array;
	/** Published membership revisions of the corresponding pages. */
	public membershipRevisions: Float64Array;
	/** One when every active row matches, or zero when explicit rows are supplied. */
	public wholePages: Uint8Array;
	/** Starting offsets into the row column, followed by the total row count. */
	public offsets: Uint32Array;
	/** Physical row indices relative to each partially matching page. */
	public rows: Uint32Array;

	/**
	 * Records that all active rows on a page were eligible for this search.
	 * Frustum backends call this immediately before testing a fully indexed,
	 * category-compatible page, including pages that yield no hits. Omit the
	 * call when coverage is uncertain so consumers can test that page directly.
	 */
	public coverPage?(tableId: number, pageId: number, count: number, membership: number): void;

	/**
	 * Allocates initial capacity for the page and explicit row columns.
	 *
	 * @param pageCapacity - Expected number of matching pages.
	 * @param rowCapacity - Expected total number of explicit row indices.
	 */
	constructor(pageCapacity = 0, rowCapacity = 0) {
		assert(Number.isSafeInteger(pageCapacity) && pageCapacity >= 0, 'Invalid spatial page capacity');
		assert(Number.isSafeInteger(rowCapacity) && rowCapacity >= 0, 'Invalid spatial page row capacity');
		this.tableIds = new Uint32Array(pageCapacity);
		this.pageIds = new Uint32Array(pageCapacity);
		this.membershipRevisions = new Float64Array(pageCapacity);
		this.wholePages = new Uint8Array(pageCapacity);
		this.offsets = new Uint32Array(pageCapacity + 1);
		this.rows = new Uint32Array(rowCapacity);
	}

	/**
	 * Begins a query without reallocating or clearing the retained storage.
	 *
	 * @param revision - Current published index revision.
	 */
	public reset(revision: number): void {
		this.count = 0;
		this.rowCount = 0;
		this.revision = revision;
		this.offsets[0] = 0;
	}

	/**
	 * Ensures all page columns have room for the requested number of entries.
	 *
	 * @remarks Growth preserves the active page columns and their trailing
	 * row offset. Backing arrays may change, so obtain column references after
	 * reserving capacity.
	 *
	 * @param capacity - Minimum number of matching pages to accommodate.
	 */
	public reservePages(capacity: number): void {
		assert(Number.isSafeInteger(capacity) && capacity >= 0, 'Invalid spatial page capacity');
		if (capacity <= this.tableIds.length) {
			return;
		}

		const length = Math.max(capacity, this.tableIds.length * 2);
		const tableIds = new Uint32Array(length);
		const pageIds = new Uint32Array(length);
		const membershipRevisions = new Float64Array(length);
		const wholePages = new Uint8Array(length);
		const offsets = new Uint32Array(length + 1);
		tableIds.set(this.tableIds.subarray(0, this.count));
		pageIds.set(this.pageIds.subarray(0, this.count));
		membershipRevisions.set(this.membershipRevisions.subarray(0, this.count));
		wholePages.set(this.wholePages.subarray(0, this.count));
		offsets.set(this.offsets.subarray(0, this.count + 1));
		this.tableIds = tableIds;
		this.pageIds = pageIds;
		this.membershipRevisions = membershipRevisions;
		this.wholePages = wholePages;
		this.offsets = offsets;
	}

	/**
	 * Ensures the explicit row column has the requested capacity.
	 *
	 * @remarks Growth preserves the active row indices. Whole-page results do
	 * not occupy the row column.
	 *
	 * @param capacity - Minimum total number of explicit row indices.
	 */
	public reserveRows(capacity: number): void {
		assert(Number.isSafeInteger(capacity) && capacity >= 0, 'Invalid spatial page row capacity');
		if (capacity <= this.rows.length) {
			return;
		}

		const rows = new Uint32Array(Math.max(capacity, this.rows.length * 2));
		rows.set(this.rows.subarray(0, this.rowCount));
		this.rows = rows;
	}

	/**
	 * Releases retained page and row storage and clears the active results.
	 *
	 * @remarks The empty buffer retains just its trailing zero offset. It can
	 * be reused by reserving capacity for a subsequent query.
	 */
	public dispose(): void {
		this.count = 0;
		this.rowCount = 0;
		this.revision = 0;
		this.tableIds = new Uint32Array(0);
		this.pageIds = new Uint32Array(0);
		this.membershipRevisions = new Float64Array(0);
		this.wholePages = new Uint8Array(0);
		this.offsets = new Uint32Array(1);
		this.rows = new Uint32Array(0);
	}

	/** Releases retained storage through the disposable protocol. */
	public [Symbol.dispose](): void {
		this.dispose();
	}
}
