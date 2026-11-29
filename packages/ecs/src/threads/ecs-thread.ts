import { ecsWorkerSource } from '#ecs-worker-source';

import { thread } from './thread';
import type { Thread } from './thread';

/**
 * RPC contract implemented by an ECS worker for setup, execution, synchronization, and
 * shutdown.
 */
export type EcsWorkerApi = typeof import('../worker/ecs-worker').default;

/**
 * Thread handle connected to a worker using the ECS worker protocol.
 */
export const EcsThread: Thread<EcsWorkerApi> = thread(
	ecsWorkerSource,
	{ type: 'module', name: 'ecs-worker' }
);
