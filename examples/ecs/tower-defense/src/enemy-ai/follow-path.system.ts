import { query, read, write } from '@dark-star/ecs';
import { Rotation3 } from '@dark-star/transforms3';

import { MatchState } from '../core/match-state.component';
import { simulating } from '../core/simulating';
import { Time } from '../core/time.component';
import { applyVelocity } from '../movement/apply-velocity.system';
import { MoveSpeed } from '../movement/move-speed.component';
import { Movement } from '../movement/movement.component';
import { Velocity } from '../transforms/velocity.component';

import { PathId } from './path-id.component';
import { PathProgress } from './path-progress.component';
import { WaypointIndex } from './waypoint-index.component';
import { getPath } from './path-data';

const ARRIVAL_EPSILON = 0.14;
const ARRIVAL_EPSILON_SQ = ARRIVAL_EPSILON * ARRIVAL_EPSILON;

export const followPath = query()
	.with(PathId, WaypointIndex, Movement, Velocity, MoveSpeed, PathProgress, Rotation3)
	.select(
		read(PathId),
		write(WaypointIndex),
		read(Movement),
		write(Velocity),
		read(MoveSpeed),
		write(PathProgress),
		write(Rotation3)
	)
	.system([read(MatchState), read(Time)], (followers, match, time) => {
		if (!simulating(match)) {
			return;
		}
		const inverseStep = 1 / time.deltaSeconds;
		for (const [count, pathIds, waypointIndexes, movements, velocities, speeds, progress, rotations] of followers) {
			for (let i = 0; i < count; i++) {
				const pathId = pathIds.value[i];
				let waypointIndex = waypointIndexes.value[i];

				const waypoints = getPath(pathId)?.waypoints;
				let waypoint = waypoints?.[waypointIndex];
				if (!waypoints || !waypoint) {
					progress.value[i] = waypoints ? 1 : 0;
					velocities.x[i] = 0;
					velocities.y[i] = 0;
					velocities.z[i] = 0;
					continue;
				}

				let dx = waypoint.x - movements.x[i];
				let dy = waypoint.y - movements.y[i];
				let dz = waypoint.z - movements.z[i];
				let distSq = dx * dx + dy * dy + dz * dz;

				if (distSq <= ARRIVAL_EPSILON_SQ) {
					waypointIndex++;
					waypointIndexes.value[i] = waypointIndex;
					waypoint = waypoints[waypointIndex];
					if (!waypoint) {
						progress.value[i] = 1;
						velocities.x[i] = 0;
						velocities.y[i] = 0;
						velocities.z[i] = 0;
						continue;
					}

					const rotation = waypoint.rotation;
					rotations.x[i] = rotation.x;
					rotations.y[i] = rotation.y;
					rotations.z[i] = rotation.z;
					rotations.w[i] = rotation.w;
					progress.value[i] = waypointIndex / (waypoints.length - 1);
					dx = waypoint.x - movements.x[i];
					dy = waypoint.y - movements.y[i];
					dz = waypoint.z - movements.z[i];
					distSq = dx * dx + dy * dy + dz * dz;
				}

				const speed = speeds.value[i];
				if (speed <= 0 || distSq === 0) {
					velocities.x[i] = 0;
					velocities.y[i] = 0;
					velocities.z[i] = 0;
					continue;
				}

				// Let a fast enemy reach its waypoint in this step without crossing it.
				const scale = Math.min(speed / Math.sqrt(distSq), inverseStep);
				velocities.x[i] = dx * scale;
				velocities.y[i] = dy * scale;
				velocities.z[i] = dz * scale;
				progress.value[i] = waypointIndex / (waypoints.length - 1);
			}
		}
	})
	.parallel()
	.before(applyVelocity);
