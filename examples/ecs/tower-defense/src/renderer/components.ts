import { component, float32, tag, uint8 } from '@dark-star/ecs';

export const MeshAsset = {
    Terrain: 0,
    TowerBase: 1,
    Turret: 2,
    Pad: 3,
    Enemy: 4,
    EnemyDistant: 5,
    Projectile: 6,
    Impact: 7,
    BuildGrid: 8,
    BuildCursor: 9
} as const;

export const Mesh = component({ asset: uint8 });
export const Material = component({ red: float32, green: float32, blue: float32 });
export const ActiveCamera = tag();
export const PerspectiveCamera = component({ fov: float32 });
export const OrbitCamera = component({
    centerX: float32,
    centerY: float32,
    yaw: float32,
    pitch: float32,
    distance: float32,
    sector: uint8,
    edgeX: float32,
    edgeY: float32
});
export const Impact = component({ seconds: float32 });
