import { tag } from '@dark-star/ecs';

/** Marks the grid overlay showing all buildable cells. */
export const PlacementGrid = tag();

/** Marks the tinted cell highlighting a placement preview or selected tower. */
export const PlacementCursor = tag();
