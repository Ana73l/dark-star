import type { ComponentId } from '../../component';
import type { PairComponent } from '../../component/relationship';
import { getIndex, isAny, isWildcard } from '../../id';

import type { ComponentRegistry } from './component-registry';
import { PairTargetIndex } from './pair-target-index';

/**
 * Registry for pair components and their target indexing.
 */
export class PairRegistry {
    /**
     * @private
     *
     * Pair id to pair component mapping.
     */
    #pairsById: Map<ComponentId, PairComponent> = new Map();
    /**
     * @private
     *
     * Index for pairs targeting concrete entity ids.
     */
    #targetIndex: PairTargetIndex = new PairTargetIndex();
    /**
     * @private
     *
     * Component registry used to validate targets.
     */
    #componentRegistry: ComponentRegistry;

    /**
     * Creates a pair registry.
     *
     * @param componentRegistry - Component registry used to resolve component ids.
     */
    constructor(componentRegistry: ComponentRegistry) {
        this.#componentRegistry = componentRegistry;
    }

	/**
	 * @internal
	 *
	 * Whether destroying the entity needs relationship cleanup.
	 *
	 * @param id - Entity or component ID whose index is used as the pair target.
	 * @returns True when at least one registered pair targets that index.
	 */
	public hasTarget(id: ComponentId): boolean {
		return this.#targetIndex.hasTarget(getIndex(id));
	}

    /**
     * Returns an existing pair component or registers a new one.
     *
     * @param pairId - Pair id created from relation and target ids.
     * @param pair - Pair component descriptor.
     * @returns Pair component descriptor.
     */
    public getOrCreatePair(pairId: ComponentId, pair: PairComponent): PairComponent {
        const existing = this.#pairsById.get(pairId);
        if (existing) {
            return existing;
        }

        this.#pairsById.set(pairId, pair);
        return pair;
    }

    /**
     * Registers a pair id against a concrete target entity id.
     *
     * @param pairId - Pair id created from relation and target ids.
     * @param targetId - Concrete target entity id (not wildcard/any).
     * @returns void
     */
    public registerTargetPair(pairId: ComponentId, targetId: ComponentId): void {
        if (isWildcard(targetId) || isAny(targetId)) {
            return;
        }

        if (this.#componentRegistry.isRegisteredComponentId(targetId)) {
            return;
        }

        this.#targetIndex.registerPair(pairId);
    }

    /**
     * Removes all pairs targeting a given entity id.
     *
     * @param targetId - Target entity id.
     * @param callback - Invoked for each removed pair id.
     * @returns void
     */
    public removePairsForTarget(targetId: ComponentId, callback: (pairId: ComponentId) => void): void {
        if (isWildcard(targetId) || isAny(targetId)) {
            return;
        }

        const targetIndex = getIndex(targetId);
        this.#targetIndex.removeTarget(targetIndex, (pairId) => {
            this.#pairsById.delete(pairId);
            callback(pairId);
        });
    }

    /**
     * Clears all registered pairs and targets.
     *
     * @returns void
     */
    public dispose(): void {
        this.#pairsById.clear();
        this.#targetIndex.dispose();
    }
}
