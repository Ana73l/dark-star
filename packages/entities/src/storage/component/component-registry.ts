import { assert } from '@dark-star/misc';

import { NIL_ID } from '../../id';
import type { Component, ComponentId, DataComponent } from '../../component';

/**
 * Registry for component descriptors and ids.
 */
export class ComponentRegistry {
    /**
     * @private
     *
     * Component descriptor to id mapping.
     */
    #componentIds: Map<Component, ComponentId> = new Map();
    /**
     * @private
     *
     * Component id to descriptor mapping.
     */
    #componentsById: Map<ComponentId, Component> = new Map();
    /**
     * @private
     *
     * Component id to data component mapping (excludes tags).
     */
    #dataComponentsById: Map<ComponentId, DataComponent> = new Map();
    /**
     * @private
     *
     * Component ids marked as singletons.
     */
    #singletonIds: Set<ComponentId> = new Set();

    /**
     * Returns the id for a component or {@link NIL_ID} if not registered.
     *
     * @param component - Component descriptor to resolve.
     * @returns Component id or {@link NIL_ID}.
     */
    public getComponentId(component: Component): ComponentId {
        return this.#componentIds.get(component) ?? NIL_ID;
    }

    /**
     * Returns the component for an id, or null if unknown.
     *
     * @param componentId - Component id registered with this registry.
     * @returns Component descriptor or null.
     */
    public getComponentById(componentId: ComponentId): Component | null {
        return this.#componentsById.get(componentId) ?? null;
    }

    /**
     * Returns the data-bearing component for an id, or null if it is a tag.
     *
     * @param componentId - Component id registered with this registry.
     * @returns Data component descriptor or null.
     */
    public getDataComponentById(componentId: ComponentId): DataComponent | null {
        return this.#dataComponentsById.get(componentId) ?? null;
    }

    /**
     * Registers a component with a specific id.
     *
     * @param component - Component descriptor to register.
     * @param componentId - Component id assigned by an external registry.
     * @returns Assigned component id.
     */
    public register(component: Component, componentId: ComponentId): ComponentId {
        const existing = this.#componentIds.get(component);
        if (existing !== undefined) {
            return existing;
        }

        this.#componentIds.set(component, componentId);
        this.#componentsById.set(componentId, component);

        if (component.bytes > 0) {
            this.#dataComponentsById.set(componentId, component as DataComponent);
        }

        return componentId;
    }

    /**
     * Registers a data component for an existing pair id.
     *
     * @param componentId - Pair id created from a relation and target.
     * @param component - Data component to associate with the pair id.
     * @returns void
     */
    public registerPairDataComponent(componentId: ComponentId, component: DataComponent): void {
        if (!this.#dataComponentsById.has(componentId)) {
            this.#dataComponentsById.set(componentId, component);
        }
    }

    /**
     * Marks a component id as a singleton.
     *
     * @param componentId - Component id to mark as singleton.
     * @returns void
     */
    public registerSingleton(componentId: ComponentId): void {
        this.#singletonIds.add(componentId);
    }

    /**
     * Returns true when the component id is a singleton.
     *
     * @param componentId - Component id to check.
     * @returns True when the id represents a singleton.
     */
    public isSingleton(componentId: ComponentId): boolean {
        return this.#singletonIds.has(componentId);
    }

    /**
     * Returns true when the id is registered in the registry.
     *
     * @param componentId - Component id to check.
     * @returns True when the id is registered.
     */
    public isRegisteredComponentId(componentId: ComponentId): boolean {
        return this.#componentsById.has(componentId);
    }

    /**
     * Resolves a component or id into a registered id.
     *
     * @param component - Component descriptor or id.
     * @returns Registered component id.
     * @throws When the component is not registered.
     */
    public resolveComponentId(component: Component | ComponentId): ComponentId {
        if (typeof component === 'bigint') {
            return component;
        }

        const componentId = this.#componentIds.get(component);
        if (!componentId) {
            assert(false, 'Component not registered');
        }

        return componentId;
    }

    /**
     * Resolves a list of components or ids into ids.
     *
     * @param components - Component descriptors or ids.
     * @returns Registered component ids.
     * @throws When a component in the list is not registered.
     */
    public resolveComponentIds(components: readonly (Component | ComponentId)[]): ComponentId[] {
        let resolved: ComponentId[] | null = null;

        for (let i = 0; i < components.length; i++) {
            const component = components[i];
            if (typeof component === 'bigint') {
                if (resolved) {
                    resolved[i] = component;
                }
                continue;
            }

            const componentId = this.#componentIds.get(component);
            if (!componentId) {
                assert(false, 'Component not registered');
            }

            if (!resolved) {
                resolved = new Array(components.length);
                for (let j = 0; j < i; j++) {
                    resolved[j] = components[j] as ComponentId;
                }
            }

            resolved[i] = componentId;
        }

        if (resolved) {
            return resolved;
        }

        return components as ComponentId[];
    }

    /**
     * Clears all registry state.
     *
     * @returns void
     */
    public dispose(): void {
        this.#componentIds.clear();
        this.#componentsById.clear();
        this.#dataComponentsById.clear();
        this.#singletonIds.clear();
    }
}
