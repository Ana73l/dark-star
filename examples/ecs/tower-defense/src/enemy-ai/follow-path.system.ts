import { Entity, EntityCommands, Time, query, read, write } from '@dark-star/ecs';
import { Velocity3, integrateVelocity3 } from '@dark-star/kinematics3';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { MoveSpeed } from '../movement/move-speed.component';

import { PathId } from './path-id.component';
import { PathProgress } from './path-progress.component';
import { ReachedGoal } from './reached-goal.tag';
import { WaypointIndex } from './waypoint-index.component';
import { getPath } from './path-data';

const ARRIVAL_EPSILON = 0.14;
const ARRIVAL_EPSILON_SQ = ARRIVAL_EPSILON * ARRIVAL_EPSILON;

/**
 * Steer each enemy and queue its arrival while the current waypoint is in hand.
 * The scene commit publishes the tag so the next tick can resolve any lethal
 * hits before charging the stronghold for surviving arrivals.
 */
export const followPath = query()
	.with(PathId, WaypointIndex, Position3, Velocity3, MoveSpeed, PathProgress, Rotation3)
	.without(ReachedGoal)
	.select(
		Entity,
		read(PathId),
		write(WaypointIndex),
		read(Position3),
		write(Velocity3),
		read(MoveSpeed),
		write(PathProgress),
		write(Rotation3)
	)
	.system([read(MatchState), read(Time), EntityCommands], (followers, match, time, commands) => {
		const { deltaSeconds } = time;
		if (!simulating(match) || deltaSeconds === 0) {
			return;
		}
		const inverseStep = 1 / deltaSeconds;
		for (const [count, ids, pathIds, waypointIndexes, positions, velocities, speeds, progress, rotations] of followers) {
			const { x: positionsX, y: positionsY, z: positionsZ } = positions;
			const { x: velocitiesX, y: velocitiesY, z: velocitiesZ } = velocities;
			for (let i = 0; i < count; i++) {
				const pathId = pathIds.value[i];
				let waypointIndex = waypointIndexes.value[i];

				const waypoints = getPath(pathId)?.waypoints;
				let waypoint = waypoints?.[waypointIndex];
				if (!waypoints || !waypoint) {
					if (waypoints?.length) {
						commands.attach(ids[i], ReachedGoal);
					}
					progress.value[i] = waypoints ? 1 : 0;
					velocitiesX[i] = 0;
					velocitiesY[i] = 0;
					velocitiesZ[i] = 0;
					continue;
				}

				let dx = waypoint.x - positionsX[i];
				let dy = waypoint.y - positionsY[i];
				let dz = waypoint.z - positionsZ[i];
				let distSq = dx * dx + dy * dy + dz * dz;

				if (distSq <= ARRIVAL_EPSILON_SQ) {
					waypointIndex++;
					waypointIndexes.value[i] = waypointIndex;
					waypoint = waypoints[waypointIndex];
					if (!waypoint) {
						commands.attach(ids[i], ReachedGoal);
						progress.value[i] = 1;
						velocitiesX[i] = 0;
						velocitiesY[i] = 0;
						velocitiesZ[i] = 0;
						continue;
					}

					const rotation = waypoint.rotation;
					rotations.x[i] = rotation.x;
					rotations.y[i] = rotation.y;
					rotations.z[i] = rotation.z;
					rotations.w[i] = rotation.w;
					progress.value[i] = waypointIndex / (waypoints.length - 1);
					dx = waypoint.x - positionsX[i];
					dy = waypoint.y - positionsY[i];
					dz = waypoint.z - positionsZ[i];
					distSq = dx * dx + dy * dy + dz * dz;
				}

				const speed = speeds.value[i];
				if (speed <= 0 || distSq === 0) {
					velocitiesX[i] = 0;
					velocitiesY[i] = 0;
					velocitiesZ[i] = 0;
					continue;
				}

				// Let a fast enemy reach its waypoint in this step without crossing it.
				const scale = Math.min(speed / Math.sqrt(distSq), inverseStep);
				velocitiesX[i] = dx * scale;
				velocitiesY[i] = dy * scale;
				velocitiesZ[i] = dz * scale;
				progress.value[i] = waypointIndex / (waypoints.length - 1);
			}
		}
	})
	.parallel()
	.before(integrateVelocity3);
