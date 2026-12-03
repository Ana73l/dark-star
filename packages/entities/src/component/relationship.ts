import { assert } from '@dark-star/misc';
import type {
	Field,
	MutableSchemaViewAoS,
	MutableSchemaViewSoA,
	ReadonlySchemaViewAoS,
	ReadonlySchemaViewSoA,
	Schema,
	SoAContainer
} from '@dark-star/schema';

import { isPair } from '../id';
import type { EntityId } from '../id';

import {
	ComponentStorageType,
	isAoSComponent,
	isDataComponent,
	isSoAComponent
} from './component';
import type {
	Component,
	ComponentId,
	DataComponent,
	DataComponentStorage,
	DescriptorMetadata
} from './component';
import { component } from './component-factory';
import type { AoSComponent } from './component-aos';
import type { SoAComponent } from './component-soa';

/**
 * Target type allowed for pair components.
 *
 * @remarks
 * Targets may be component descriptors, component ids, or entity ids.
 */
export type PairTarget = Component | ComponentId;

/**
 * Dollar-prefixed variable that can bind to an entity endpoint when a selector is iterated.
 */
export type RelationshipVariable = `$${string}`;
/**
 * Literal entity ID or named variable used as an endpoint in a relationship term.
 */
export type RelationshipEndpoint = EntityId | RelationshipVariable;
/**
 * Limits relationship traversal for a query term.
 */
export type RelationshipOptions = Readonly<{ 
	/**
	 * Maximum number of relationship edges traversed by the term.
	 */
	maxDepth?: number }>;

/**
 * Relationship test with source and target endpoints and optional traversal depth constraints.
 *
 * @typeParam TSource - Literal entity ID or variable at the source endpoint.
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 */
export type RelationshipTerm<
	TSource extends RelationshipEndpoint = RelationshipEndpoint,
	TTarget extends RelationshipEndpoint = RelationshipEndpoint
> = Readonly<{
	/**
	 * Relationship component that labels the edge.
	 */
	relation: RelationshipDescriptor;
	/**
	 * Origin of the data, descriptor, or storage being copied.
	 */
	source: TSource;
	/**
	 * Target descriptor, view, or storage receiving the operation.
	 */
	target: TTarget;
	/**
	 * Upper depth bound for evaluating the relationship term.
	 */
	maxDepth: number;
}>;

/**
 * Tests whether a filter item is a relationship query term.
 *
 * @param value - Component descriptor or query term to inspect.
 * @returns True for a compiled relationship term descriptor.
 */
export const isRelationshipTerm = (value: Component | RelationshipTerm): value is RelationshipTerm =>
	'source' in value && 'target' in value && 'relation' in value;

/**
 * @internal
 *
 * Extracts the storage kind from a component descriptor.
 *
 * @typeParam T - Component descriptor whose storage kind is being read.
 */
type ComponentStorageOf<T> = T extends Component<any, infer S> ? S : never;
/**
 * @internal
 *
 * Keeps descriptors that provide a data-bearing AoS or SoA view.
 *
 * @typeParam T - Candidate descriptor to check for data storage.
 */
type DataComponentOf<T> =
	T extends Component<any, infer S>
	    ? S extends DataComponentStorage
	        ? T
	        : null
	    : null;

/**
 * @internal
 *
 * Chooses the descriptor that carries the data for a pair.
 *
 * @typeParam R - Relationship descriptor used to select pair data.
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 */
type PairDataComponentOf<R extends Component, TTarget> =
	ComponentStorageOf<R> extends typeof ComponentStorageType.Tag
	    ? TTarget extends Component
	        ? DataComponentOf<TTarget>
	        : null
	    : DataComponentOf<R>;

/**
 * @internal
 *
 * Extracts the schema of the pair's data-bearing descriptor.
 *
 * @typeParam R - Relationship descriptor used to select pair data.
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 */
type PairSchemaOf<R extends Component, TTarget> =
	PairDataComponentOf<R, TTarget> extends Component<infer S, any> ? S : {};

/**
 * @internal
 *
 * Selects the pair storage mode from the data-bearing descriptor, falling back to a tag.
 *
 * @typeParam R - Relationship descriptor used to select pair data.
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 */
type PairStorageOf<R extends Component, TTarget> =
	PairDataComponentOf<R, TTarget> extends Component<any, infer S>
	    ? S
	    : typeof ComponentStorageType.Tag;

/**
 * @internal
 *
 * Selects the writable view constructor for the relationship's storage kind.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 * @typeParam S - Selection or storage kind used to choose the resulting type.
 */
type CreateInstanceMethod<T extends Schema, S extends ComponentStorageType> =
	S extends typeof ComponentStorageType.AoS
	    ? (dataView: DataView, offset?: number) => MutableSchemaViewAoS<T>
	    : S extends typeof ComponentStorageType.SoA
	        ? (arrays: SoAContainer<T>, index?: number) => MutableSchemaViewSoA<T>
	        : (...args: any[]) => never;

/**
 * @internal
 *
 * Selects the read-only view constructor for the relationship's storage kind.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 * @typeParam S - Selection or storage kind used to choose the resulting type.
 */
type CreateReadonlyInstanceMethod<T extends Schema, S extends ComponentStorageType> =
	S extends typeof ComponentStorageType.AoS
	    ? (dataView: DataView, offset?: number) => ReadonlySchemaViewAoS<T>
	    : S extends typeof ComponentStorageType.SoA
	        ? (arrays: SoAContainer<T>, index?: number) => ReadonlySchemaViewSoA<T>
	        : (...args: any[]) => never;

/**
 * Descriptor for a relationship component.
 *
 * @remarks
 * Relationship descriptors behave like components and also expose
 * instance creation helpers for the underlying storage.
 *
 * @typeParam T - Schema describing relationship data.
 * @typeParam S - Storage kind for relationship data.
 */
export type RelationshipDescriptor<T extends Schema = Schema, S extends ComponentStorageType = ComponentStorageType> =
	Component<T, S> & {
	    /**
	     * Creates a writable row view when the relationship carries data.
	     */
	    createInstance: CreateInstanceMethod<T, S>;
	    /**
	     * Creates a read-only row view when the relationship carries data.
	     */
	    createReadonlyInstance: CreateReadonlyInstanceMethod<T, S>;
	    /**
	     * Creates a relationship descriptor whose pair data is stored as rows.
	     *
	     * @returns A relationship using AoS storage.
	     */
	    asAoS(): RelationshipComponent<T, typeof ComponentStorageType.AoS>;
	    /**
	     * Creates a relationship descriptor whose pair data is stored as separate field columns.
	     *
	     * @returns A relationship using SoA storage.
	     */
	    asSoA(): RelationshipComponent<T, typeof ComponentStorageType.SoA>;
	};

/**
 * Relationship component that can be invoked to produce a pair component.
 *
 * @remarks
 * Calling a relationship with a target returns a {@link PairComponent}
 * that can be used in queries and table composition.
 *
 * @typeParam T - Schema describing relationship data.
 * @typeParam S - Storage kind for relationship data.
 */
export type RelationshipComponent<T extends Schema = Schema, S extends ComponentStorageType = ComponentStorageType> =
	RelationshipDescriptor<T, S> & {
		/**
		 * Creates a query term from the current entity to the named target variable.
		 *
		 * @typeParam TTarget - Target descriptor or relationship endpoint type.
		 * @param target - Variable bound to the relationship target.
		 * @returns A relationship term with the current entity as its source.
		 */
		<const TTarget extends RelationshipVariable>(target: TTarget): RelationshipTerm<'$this', TTarget>;
		/**
		 * Creates a query term with explicit source and target endpoints.
		 *
		 * @typeParam TSource - Entity or variable type supplied as the source.
		 * @typeParam TTarget - Target descriptor or relationship endpoint type.
		 * @param source - Entity or variable at the source endpoint.
		 * @param target - Entity or variable at the target endpoint.
		 * @param options - Optional depth bounds for traversal.
		 * @returns The relationship term for query filtering.
		 */
		<const TSource extends RelationshipEndpoint, const TTarget extends RelationshipEndpoint>(
			source: TSource,
			target: TTarget,
			options?: RelationshipOptions
		): RelationshipTerm<TSource, TTarget>;
		/**
		 * Creates a pair component descriptor targeting the supplied endpoint.
		 *
		 * @typeParam TTarget - Target descriptor or relationship endpoint type.
		 * @param target - Entity ID stored as the target of the pair.
		 * @returns The component descriptor for this relationship and target.
		 */
		<TTarget extends PairTarget>(target: TTarget): PairComponent<RelationshipDescriptor<T, S>, TTarget>;
	};

/**
 * @internal
 *
 * Runtime extension of a component descriptor that can construct relationship pairs.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 * @typeParam S - Selection or storage kind used to choose the resulting type.
 */
type RelationshipComponentRuntime<T extends Schema, S extends ComponentStorageType> =
	RelationshipComponent<T, S> & {
	    /**
	     * Creates a pair descriptor for an endpoint of a relationship.
	     *
	     * @typeParam TTarget - Target descriptor or relationship endpoint type.
	     * @param target - Entity ID or endpoint used as the target.
	     * @param relation - Relationship descriptor used as the pair's relation.
	     * @returns The pair component descriptor.
	     */
	    createPair<TTarget extends PairTarget>(
	        target: TTarget,
	        relation: RelationshipDescriptor<T, S>
	    ): PairComponent<RelationshipDescriptor<T, S>, TTarget>;
	};

/**
 * @internal
 *
 * Component operations needed when constructing relationship and pair descriptors.
 */
type RelationshipShape = Component & {
	/**
	 * Creates a writable view for a data-bearing relationship component.
	 *
	 * @param args - Backing storage and row arguments accepted by the component.
	 * @returns The writable component view.
	 */
	createInstance: (...args: never[]) => unknown;
	/**
	 * Creates a read-only view for a data-bearing relationship component.
	 *
	 * @param args - Backing storage and row arguments accepted by the component.
	 * @returns The read-only component view.
	 */
	createReadonlyInstance: (...args: never[]) => unknown;
	/**
	 * Selects row-based storage for the relationship's component descriptor.
	 *
	 * @returns The component using AoS storage when supported.
	 */
	asAoS(): Component;
	/**
	 * Selects column-based storage for the relationship's component descriptor.
	 *
	 * @returns The component using SoA storage when supported.
	 */
	asSoA(): Component;
};

/**
 * Component that represents a relation/target pair.
 *
 * @remarks
 * Pair components carry relation and target metadata and may expose
 * data when either side is a data component.
 *
 * @typeParam R - Relationship descriptor type.
 * @typeParam TTarget - Target type for the pair.
 */
export type PairComponent<
	R extends RelationshipShape = RelationshipDescriptor,
	TTarget extends PairTarget = PairTarget
> = Component<PairSchemaOf<R, TTarget>, PairStorageOf<R, TTarget>> & {
	/**
	 * Relationship component that labels the edge.
	 */
	readonly relation: R;
	/**
	 * Target descriptor, view, or storage receiving the operation.
	 */
	readonly target: TTarget;
	/**
	 * Descriptor providing the pair's stored fields, or null for a data-less pair.
	 */
	readonly dataComponent: DataComponent | null;
};

/**
 * Returns true when the component is a pair component.
 *
 * @param component - Component descriptor to check.
 * @returns True when the component is a pair component.
 */
export const isPairComponent = (component: Component): component is PairComponent => {
	if (!component || typeof component !== 'object') {
	    return false;
	}

	return 'relation' in component && 'target' in component && 'dataComponent' in component;
};

/**
 * @internal
 *
 * Resolves the data component for a pair, if any.
 *
 * @param relation - Relation descriptor.
 * @param target - Pair target.
 * @returns Data component or null when both sides are tags.
 */
const getPairDataComponent = (relation: Component, target: PairTarget): DataComponent | null => {
	if (isDataComponent(relation)) {
	    return relation as DataComponent;
	}

	if (typeof target !== 'bigint' && isDataComponent(target)) {
	    return target as DataComponent;
	}

	return null;
};

function rejectPairMetadata(): never {
	assert(false, 'Set metadata on the relationship descriptor instead of an individual pair');
}

/**
 * @internal
 *
 * Creates a pair component descriptor from relation and target.
 *
 * @param relation - Relation descriptor.
 * @param target - Pair target.
 * @returns Pair component descriptor.
 * @throws When the target is a pair.
 * @typeParam R - Relationship descriptor used to select pair data.
 * @typeParam TTarget - Target descriptor or relationship endpoint type.
 */
const createPairComponent = <R extends RelationshipShape, TTarget extends PairTarget>(
	relation: R,
	target: TTarget
): PairComponent<R, TTarget> => {
	if (typeof target === 'bigint') {
	    assert(!isPair(target), 'Pairs cannot target other pairs');
	} else {
	    assert(!isPairComponent(target as Component), 'Pairs cannot target other pairs');
	}

	const dataComponent = getPairDataComponent(relation, target);
	const storage = (dataComponent ? dataComponent.storage : ComponentStorageType.Tag) as PairStorageOf<R, TTarget>;
	const schema = (dataComponent ? dataComponent.schema : {}) as Readonly<PairSchemaOf<R, TTarget>>;

	return {
	    relation,
	    target,
	    dataComponent,
	    bytes: dataComponent ? dataComponent.bytes : 0,
	    alignment: dataComponent ? dataComponent.alignment : 0,
	    storage,
	    schema,
		name: undefined,
		displayName: undefined,
		description: undefined,
		meta: rejectPairMetadata,
	    define<V, K extends string = string>(_key: K, _field: Field<V>): Component<any, any> {
	        assert(false, 'Pair components cannot be extended');
	    },
	    extend<U extends Schema>(_schema: U): Component<any, any> {
	        assert(false, 'Pair components cannot be extended');
	    },
	    clone(): Component<any, any> {
	        assert(false, 'Pair components cannot be cloned');
	    }
	};
};

/**
 * @internal
 *
 * Owns the underlying component descriptor and constructs typed relationship and pair
 * descriptors.
 *
 * @typeParam T - Schema describing the fields of the stored data.
 * @typeParam S - Selection or storage kind used to choose the resulting type.
 */
class RelationshipComponentState<T extends Schema, S extends ComponentStorageType> {
	/**
	 * Total byte size of one relationship row.
	 */
	public readonly bytes: number;
	/**
	 * Alignment requirement for the relationship schema.
	 */
	public readonly alignment: number;
	/**
	 * Storage kind for the relationship data.
	 */
	public readonly storage: S;
	/**
	 * Relationship schema.
	 */
	public readonly schema: Readonly<T>;

	/**
	 * @private
	 *
	 * Base component descriptor used to build relationship behavior.
	 */
	#base: Component<T, S>;

	/**
	 * Creates a relationship component state wrapper.
	 *
	 * @param base - Base component descriptor.
	 */
	constructor(base: Component<T, S>) {
	    this.#base = base;
	    this.bytes = base.bytes;
	    this.alignment = base.alignment;
	    this.storage = base.storage;
	    this.schema = base.schema;
	}

	/**
	 * Creates a pair component from this relationship and a target.
	 *
	 * @param target - Target component or id.
	 * @param relation - Relationship descriptor used as the relation side.
	 * @returns Pair component descriptor.
	 * @throws When the target is a pair.
	 * @typeParam TTarget - Target descriptor or relationship endpoint type.
	 */
	public createPair<TTarget extends PairTarget>(
	    target: TTarget,
	    relation: RelationshipDescriptor<T, S>
	): PairComponent<RelationshipDescriptor<T, S>, TTarget> {
	    return createPairComponent(relation, target);
	}

	/**
	 * Returns a new relationship component with an additional field.
	 *
	 * @param key - Name of the field to add.
	 * @param field - Field descriptor describing the field type.
	 * @returns Relationship component descriptor.
	 * @typeParam V - Value type of the field or view.
	 * @typeParam K - Property name selected or added by the operation.
	 */
	public define<V, K extends string = string>(
	    key: K,
	    field: Field<V>
	): RelationshipComponent<T & Record<K, Field<V>>, any> {
	    return createRelationshipComponent(this.#base.define(key, field));
	}

	/**
	 * Returns a new relationship component with merged schema.
	 *
	 * @param schema - Additional schema fields to merge.
	 * @returns Relationship component descriptor.
	 * @typeParam U - Additional schema or component shape supplied by the operation.
	 */
	public extend<U extends Schema>(schema: U): RelationshipComponent<T & U, any> {
	    return createRelationshipComponent(this.#base.extend(schema));
	}

	/**
	 * Returns a cloned relationship component.
	 *
	 * @returns Relationship component descriptor.
	 */
	public clone(): RelationshipComponent<T, S> {
	    return createRelationshipComponent(this.#base.clone());
	}

	/**
	 * Creates a mutable instance view for relationship data.
	 *
	 * @param data - Backing data container.
	 * @param index - Row index.
	 * @returns Mutable instance view.
	 */
	public createInstance(data: any, index?: number): ReturnType<CreateInstanceMethod<T, S>> {
	    if (isAoSComponent(this.#base)) {
	        return this.#base.createInstance(data as DataView, index) as ReturnType<CreateInstanceMethod<T, S>>;
	    }

	    if (isSoAComponent(this.#base)) {
	        return this.#base.createInstance(data as SoAContainer<T>, index) as ReturnType<CreateInstanceMethod<T, S>>;
	    }

	    assert(false, 'Cannot create instance for tag relationship');
	}

	/**
	 * Creates a readonly instance view for relationship data.
	 *
	 * @param data - Backing data container.
	 * @param index - Row index.
	 * @returns Readonly instance view.
	 */
	public createReadonlyInstance(data: any, index?: number): ReturnType<CreateReadonlyInstanceMethod<T, S>> {
	    if (isAoSComponent(this.#base)) {
	        return this.#base.createReadonlyInstance(data as DataView, index) as ReturnType<CreateReadonlyInstanceMethod<T, S>>;
	    }

	    if (isSoAComponent(this.#base)) {
	        return this.#base.createReadonlyInstance(data as SoAContainer<T>, index) as ReturnType<CreateReadonlyInstanceMethod<T, S>>;
	    }

	    assert(false, 'Cannot create instance for tag relationship');
	}

	/**
	 * Converts the relationship to AoS storage when possible.
	 *
	 * @returns Relationship component descriptor with AoS storage.
	 * @throws When called on a tag relationship.
	 */
	public asAoS(): RelationshipComponent<T, typeof ComponentStorageType.AoS> {
	    if (isAoSComponent(this.#base)) {
	        return createRelationshipComponent(this.#base as AoSComponent<T>);
	    }

	    if (isSoAComponent(this.#base)) {
	        return createRelationshipComponent(this.#base.asAoS() as AoSComponent<T>);
	    }

	    assert(false, 'Cannot convert tag relationship to AoS storage');
	}

	/**
	 * Converts the relationship to SoA storage when possible.
	 *
	 * @returns Relationship component descriptor with SoA storage.
	 * @throws When called on a tag relationship.
	 */
	public asSoA(): RelationshipComponent<T, typeof ComponentStorageType.SoA> {
	    if (isSoAComponent(this.#base)) {
	        return createRelationshipComponent(this.#base as SoAComponent<T>);
	    }

	    if (isAoSComponent(this.#base)) {
	        return createRelationshipComponent(this.#base.asSoA() as SoAComponent<T>);
	    }

	    assert(false, 'Cannot convert tag relationship to SoA storage');
	}
}

/**
 * @internal
 *
 * Wraps a base component as a relationship component.
 *
 * @param base - Base component descriptor.
 * @returns Relationship component descriptor.
 * @typeParam T - Schema describing the fields of the stored data.
 * @typeParam S - Selection or storage kind used to choose the resulting type.
 */
const createRelationshipComponent = <T extends Schema, S extends ComponentStorageType>(
	base: Component<T, S>
): RelationshipComponent<T, S> => {
	const impl = new RelationshipComponentState(base);
	let name: string | undefined;
	let displayName: string | undefined;
	let description: string | undefined;

	let relationshipComponent = null as unknown as RelationshipComponentRuntime<T, S>;
	relationshipComponent = ((
		first: PairTarget | RelationshipVariable,
		second?: RelationshipEndpoint,
		options?: RelationshipOptions
	) => {
		const relation = relationshipComponent as RelationshipDescriptor<T, S>;
		if (second === undefined) {
			if (typeof first === 'string') {
				return { relation, source: '$this', target: first, maxDepth: 1 };
			}

			return impl.createPair(first, relation);
		}

		assert(typeof first === 'bigint' || typeof first === 'string', 'Expected an entity id or relationship variable');

		const maxDepth = options?.maxDepth ?? 1;
		assert(maxDepth === Infinity || (Number.isSafeInteger(maxDepth) && maxDepth >= 1), 'Invalid relationship maxDepth');

		return { relation, source: first, target: second, maxDepth };
	}) as RelationshipComponentRuntime<T, S>;

	Object.assign(relationshipComponent, impl);
	// Function objects already have a non-writable name property.
	Object.defineProperties(relationshipComponent, {
		name: { get: () => name },
		displayName: { get: () => displayName },
		description: { get: () => description }
	});
	relationshipComponent.meta = (patch: Partial<DescriptorMetadata>) => {
		if ('name' in patch) {
			const { name: nextName } = patch;
			assert(
				nextName === undefined || (typeof nextName === 'string' && nextName.trim().length > 0),
				'Component name must be a non-blank string'
			);
			name = nextName;
		}
		if ('displayName' in patch) {
			displayName = patch.displayName;
		}
		if ('description' in patch) {
			description = patch.description;
		}
		return relationshipComponent;
	};
	relationshipComponent.createPair = function<TTarget extends PairTarget>(
	    target: TTarget,
	    relation: RelationshipDescriptor<T, S>
	): PairComponent<RelationshipDescriptor<T, S>, TTarget> {
	    return impl.createPair(target, relation);
	} as RelationshipComponentRuntime<T, S>['createPair'];
	relationshipComponent.define = function<V, K extends string = string>(
	    key: K,
	    field: Field<V>
	): RelationshipComponent<T & Record<K, Field<V>>, any> {
	    return impl.define(key, field);
	} as RelationshipComponentRuntime<T, S>['define'];
	relationshipComponent.extend = function<U extends Schema>(schema: U): RelationshipComponent<T & U, any> {
	    return impl.extend(schema);
	} as RelationshipComponentRuntime<T, S>['extend'];
	relationshipComponent.clone = function(): RelationshipComponent<T, S> {
	    return impl.clone();
	} as RelationshipComponentRuntime<T, S>['clone'];
	relationshipComponent.createInstance = function(data: any, index?: number): ReturnType<CreateInstanceMethod<T, S>> {
	    return impl.createInstance(data, index);
	} as RelationshipComponentRuntime<T, S>['createInstance'];
	relationshipComponent.createReadonlyInstance = function(
	    data: any,
	    index?: number
	): ReturnType<CreateReadonlyInstanceMethod<T, S>> {
	    return impl.createReadonlyInstance(data, index);
	} as RelationshipComponentRuntime<T, S>['createReadonlyInstance'];
	relationshipComponent.asAoS = function(): RelationshipComponent<T, typeof ComponentStorageType.AoS> {
		return impl.asAoS().meta({ name, displayName, description });
	} as RelationshipComponentRuntime<T, S>['asAoS'];
	relationshipComponent.asSoA = function(): RelationshipComponent<T, typeof ComponentStorageType.SoA> {
		return impl.asSoA().meta({ name, displayName, description });
	} as RelationshipComponentRuntime<T, S>['asSoA'];

	return relationshipComponent;
};

/**
 * Creates a tag-based relationship component descriptor.
 *
 * @remarks
 * Tag relationships carry no data and produce tag-based pair components.
 *
 * @returns Tag relationship component descriptor.
 *
 * @example
 * ```ts
 * import { relationship } from '@dark-star/entities';
 *
 * const Likes = relationship();
 * ```
 *
 * @throws When a pair targets another pair.
 * @see PairComponent
 */
export function relationship(): RelationshipComponent<{}, typeof ComponentStorageType.Tag>;
/**
 * Creates a data relationship component descriptor.
 *
 * @remarks
 * Schema-based relationships store data using SoA by default.
 *
 * @param schema - Schema for relationship data.
 * @returns Data relationship component descriptor.
 *
 * @typeParam T - Schema describing relationship data.
 *
 * @example
 * ```ts
 * import { relationship } from '@dark-star/entities';
 * import { uint32 } from '@dark-star/schema';
 *
 * const Health = relationship({ value: uint32 });
 * ```
 *
 * @throws When a pair targets another pair.
 * @see PairComponent
 */
export function relationship<T extends Schema>(schema: T): RelationshipComponent<T, typeof ComponentStorageType.SoA>;
/**
 * Implementation signature for relationship overloads.
 *
 * @param schema - Optional schema describing relationship data.
 * @returns Relationship component descriptor.
 *
 * @typeParam T - Schema describing relationship data.
 */
export function relationship<T extends Schema = Schema>(
	schema?: T
): RelationshipComponent<T, typeof ComponentStorageType.SoA> | RelationshipComponent<{}, typeof ComponentStorageType.Tag> {
	const base = component(schema as T);

	return createRelationshipComponent(base);
}

