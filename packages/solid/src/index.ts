/**
 * @packageDocumentation
 *
 * SolidJS bindings for a Dark Star world. Mount a WorldProvider to observe
 * committed snapshots and send events through the existing game loop.
 */
export { WorldProvider, useWorld } from './world-provider';
export type { WorldProviderProps } from './world-provider';
export { useComponent, useHas, useSingleton } from './component';
export type { ComponentSnapshot, EntitySource } from './component';
export { useCount, useQuery } from './query';
export type { MembershipQuery } from './query';
export { useEmit } from './event';
