import {
    assert,
    Entity,
    entityLookup,
    query,
    read,
    system,
    SystemLocal,
    Time,
    write
} from '@dark-star/ecs';
import {
    ActiveCamera,
    CameraUp,
    FlyCamera3,
    FollowCamera3,
    OrbitCamera3
} from '@dark-star/graphics';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import { compose, identity } from '../matrix';

const HALF_PI = Math.PI / 2;

const tracking = query()
    .with(ActiveCamera, Position3, Rotation3, OrbitCamera3, FollowCamera3)
    .select(Entity, write(OrbitCamera3), read(FollowCamera3));

const controlled = query()
    .with(ActiveCamera, Position3, Rotation3)
    .withAny(OrbitCamera3, FlyCamera3)
    .select(write(Position3), write(Rotation3), read(OrbitCamera3), read(FlyCamera3));

/**
 * Updates active orbit and fly camera transforms from their controls and follow targets.
 *
 * @remarks
 * `Render()` registers this system in `RenderPhase` under `PostTick`. Update
 * controls and follow targets in `Tick`. To read the resulting pose before
 * drawing, register the reader in `RenderPhase` and chain
 * `.after(updateCameras).before(renderer.prepare)`.
 *
 * The system resolves all targets before moving any camera so a camera that tracks
 * another camera sees a consistent snapshot regardless of archetype order.
 * The resulting transforms are available to gameplay, culling and drawing
 * even when a world runs without a canvas.
 */
export const updateCameras = system(
    [tracking, entityLookup(read(Position3)), controlled, read(Time), SystemLocal(identity)],
    (followers, positions, cameras, time, basis) => {
        for (const [count, ids, orbit, follow] of followers) {
            for (let row = 0; row < count; row++) {
                // Following the camera's own eye would add the orbit offset every tick.
                if (follow.target[row] === ids[row]) {
                    continue;
                }

                const target = positions.get(follow.target[row], Position3);
                if (target) {
                    orbit.targetX[row] = target.x + follow.offsetX[row];
                    orbit.targetY[row] = target.y + follow.offsetY[row];
                    orbit.targetZ[row] = target.z + follow.offsetZ[row];
                }
            }
        }

        const { deltaSeconds } = time;
        for (const [count, position, rotation, orbit, fly] of cameras) {
            const controller = orbit ?? fly;
            assert(controller, 'A camera controller is required');
            const { yaw, pitch, upAxis } = controller;

            for (let row = 0; row < count; row++) {
                const axis = upAxis[row];
                assert(axis === CameraUp.Y || axis === CameraUp.Z, 'Invalid camera up axis');
                assert(
                    Number.isFinite(yaw[row]) && Number.isFinite(pitch[row]),
                    'Invalid camera angles'
                );

                const zUp = axis === CameraUp.Z;
                const heading = (yaw[row] + (zUp ? HALF_PI : 0)) * 0.5;
                const elevation = ((zUp ? HALF_PI : 0) + (orbit ? -pitch[row] : pitch[row])) * 0.5;
                const sinYaw = Math.sin(heading);
                const cosYaw = Math.cos(heading);
                const sinPitch = Math.sin(elevation);
                const cosPitch = Math.cos(elevation);

                // Rotate about world up, then tilt around the camera's local X axis.
                const x = cosYaw * sinPitch;
                const y = sinYaw * (zUp ? sinPitch : cosPitch);
                const z = sinYaw * (zUp ? cosPitch : -sinPitch);
                const w = cosYaw * cosPitch;
                rotation.x[row] = x;
                rotation.y[row] = y;
                rotation.z[row] = z;
                rotation.w[row] = w;

                // Camera space is right (+X), up (+Y), backward (+Z).
                compose(basis, 0, 0, 0, x, y, z, w);
                if (orbit) {
                    const distance = orbit.distance[row];
                    assert(
                        distance >= 0 && Number.isFinite(distance),
                        'Invalid camera orbit distance'
                    );
                    position.x[row] = orbit.targetX[row] + basis[8] * distance;
                    position.y[row] = orbit.targetY[row] + basis[9] * distance;
                    position.z[row] = orbit.targetZ[row] + basis[10] * distance;
                } else if (fly && deltaSeconds !== 0) {
                    const dx = fly.right[row] * deltaSeconds;
                    const dy = fly.up[row] * deltaSeconds;
                    const dz = -fly.forward[row] * deltaSeconds;
                    position.x[row] += basis[0] * dx + basis[4] * dy + basis[8] * dz;
                    position.y[row] += basis[1] * dx + basis[5] * dy + basis[9] * dz;
                    position.z[row] += basis[2] * dx + basis[6] * dy + basis[10] * dz;
                }
            }
        }
    }
)
    .forceOnMainThread()
    .meta({
        name: '@dark-star/render/updateCameras',
        displayName: 'Update Cameras',
        description: 'Resolves follow targets and updates active orbit and fly camera transforms.'
    });
