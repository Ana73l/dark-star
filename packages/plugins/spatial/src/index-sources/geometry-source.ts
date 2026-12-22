import { assert, Entity, entityLookup, query, read } from '@dark-star/ecs';
import type { Component, DataComponent, ReadonlyTable, ReadonlyTablePage } from '@dark-star/ecs';

import { SpatialCategory } from '../spatial-category.component';
import { SpatialStatic } from '../spatial-static.component';

import { QuerySpatialPage, QuerySpatialPages, type BindPage, type BoundsProjection } from './query-spatial-pages';
import type { SpatialSource } from './spatial-source';

/** @internal Column indices shared by pages in a shape's archetype. */
export interface ShapeColumns {
	position: number;
	box: number;
	round: number;
	rotation: number;
	scale: number;
}

/** @internal Descriptors and page projection for one coordinate space. */
interface Geometry<TBounds> {
	aabb: DataComponent;
	point: Component;
	position: DataComponent;
	box: DataComponent;
	round: DataComponent;
	rotation: DataComponent;
	scale: DataComponent;
	points: (page: ReadonlyTablePage, position: number) => TBounds;
	project: (page: ReadonlyTablePage, columns: ShapeColumns) => BoundsProjection<TBounds>;
}

/**
 * @internal Selects shape-bearing tables and binds their data columns once per thread.
 * Explicit world bounds take precedence. A local shape enters the index only
 * when its position is present. Neither layer indexes an entity twice.
 */
export function geometrySource<TBounds>(geometry: Geometry<TBounds>): SpatialSource<TBounds> {
	const { aabb, point, box, round, position, rotation, scale } = geometry;
	// Optional transform columns participate in scheduling even though only shapes filter tables.
	const access = entityLookup(
		read(aabb), read(position), read(box), read(round), read(rotation), read(scale), read(SpatialCategory)
	);

	function layer(stationary: boolean): SpatialSource<TBounds>[number] {
		const shapes = query().withAny(aabb, point, box, round);
		const selector = (stationary ? shapes.with(SpatialStatic) : shapes.without(SpatialStatic)).select(Entity);
		return {
			mainThreadOnly: false,
			conflictsWith: (other) => access.conflictsWith(other),
			resolve(world) {
				const tables = world.queries.registerQuery(selector.filter);
				const pointId = world.registry.resolveComponentId(point);
				const pages = new QuerySpatialPages<TBounds>(tables, world.registry, (table) =>
					bindGeometry(table, geometry, world.registry.hasComponentInTable(pointId, table.id, table))
				);
				return {
					get pages() {
						world.revisions.enable();
						assert(world.revisions.current > 0, 'Access spatial pages on main before worker collection');
						return pages;
					},
					*[Symbol.iterator]() {
						for (const page of pages) {
							yield [page.count, page.entities, page.bounds, page.category] as const;
						}
					}
				};
			}
		};
	}

	return [layer(false), layer(true)];
}

/**
 * Cache a table's shape and the exact columns whose revisions can change its bounds.
 * An explicit AABB is independent of every transform. A sphere's rotation is irrelevant.
 */
function bindGeometry<TBounds>(
	table: ReadonlyTable,
	geometry: Geometry<TBounds>,
	isPoint: boolean
): BindPage<TBounds> | undefined {
	const { aabb, box, round, position, rotation, scale } = geometry;
	// Column zero contains entity IDs. Data columns follow the table layout.
	const column = (type: DataComponent) =>
		table.columnLayout.findIndex((entry) => entry.component === type) + 1;
	const category = column(SpatialCategory) || -1;
	const bounds = column(aabb);
	if (bounds) {
		const inputs = [bounds];
		return (page) => new QuerySpatialPage(
			table.id, page, inputs, category, page.columns[bounds].getBatch(true) as TBounds
		);
	}

	const center = column(position);
	if (!center) {
		return;
	}
	const inputs = [center];
	const dimensions = column(box);
	const radius = column(round);
	assert(
		Number(isPoint) + Number(dimensions > 0) + Number(radius > 0) === 1,
		'Choose one local shape per entity or supply explicit world bounds'
	);
	if (isPoint) {
		return (page) => new QuerySpatialPage(
			table.id, page, inputs, category, geometry.points(page, center)
		);
	}
	const columns = {
		position: center,
		box: dimensions,
		round: radius,
		rotation: dimensions && column(rotation),
		scale: column(scale)
	};
	inputs.push(dimensions || radius);
	if (columns.rotation) {
		inputs.push(columns.rotation);
	}
	if (columns.scale) {
		inputs.push(columns.scale);
	}
	return (page) => new QuerySpatialPage(
		table.id, page, inputs, category, undefined, geometry.project(page, columns)
	);
}
