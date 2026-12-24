import type { EntityId } from '@dark-star/ecs';
import { Aabb3, Box3, Sphere3 } from '@dark-star/geometry3';
import { Position3, Rotation3 } from '@dark-star/transforms3';

import type { EnvironmentAccess } from './environment';

/** Reusable world-space boundary shared by camera regions and patches of mist. */
export class VolumeShape {
	public x = 0;
	public y = 0;
	public z = 0;
	public radius = 0;
	public halfX = 0;
	public halfY = 0;
	public halfZ = 0;
	public qx = 0;
	public qy = 0;
	public qz = 0;
	public qw = 1;

	/**
	 * Resolve world-space corners first. Centered shapes need a position and
	 * boxes store the inverse rotation so camera and fragment tests agree.
	 * An incomplete region has no influence while its shape is being built.
	 */
	public read(id: EntityId, lookup: EnvironmentAccess): boolean {
		this.radius = this.qx = this.qy = this.qz = 0;
		this.qw = 1;
		const bounds = lookup.get(id, Aabb3);
		if (bounds) {
			this.x = (bounds.minX + bounds.maxX) * 0.5;
			this.y = (bounds.minY + bounds.maxY) * 0.5;
			this.z = (bounds.minZ + bounds.maxZ) * 0.5;
			this.halfX = (bounds.maxX - bounds.minX) * 0.5;
			this.halfY = (bounds.maxY - bounds.minY) * 0.5;
			this.halfZ = (bounds.maxZ - bounds.minZ) * 0.5;
		} else {
			const position = lookup.get(id, Position3);
			if (!position) {
				return false;
			}

			this.x = position.x;
			this.y = position.y;
			this.z = position.z;
			const sphere = lookup.get(id, Sphere3);
			if (sphere) {
				this.radius = sphere.radius;
				this.halfX = this.halfY = this.halfZ = 0;
				return this.radius > 0 && Number.isFinite(this.x + this.y + this.z + this.radius);
			}

			const box = lookup.get(id, Box3);
			if (!box) {
				return false;
			}

			this.halfX = box.halfWidth;
			this.halfY = box.halfHeight;
			this.halfZ = box.halfDepth;
			const q = lookup.get(id, Rotation3);
			if (q) {
				const length = Math.hypot(q.x, q.y, q.z, q.w);
				if (length > 0) {
					this.qx = -q.x / length;
					this.qy = -q.y / length;
					this.qz = -q.z / length;
					this.qw = q.w / length;
				}
			}
		}

		return (
			this.halfX >= 0 &&
			this.halfY >= 0 &&
			this.halfZ >= 0 &&
			Number.isFinite(this.x + this.y + this.z + this.halfX + this.halfY + this.halfZ)
		);
	}

	/** Shortest distance from the eye to the solid, including zero anywhere inside. */
	public distance(x: number, y: number, z: number): number {
		x -= this.x;
		y -= this.y;
		z -= this.z;
		if (this.radius > 0) {
			return Math.max(0, Math.hypot(x, y, z) - this.radius);
		}

		const { qx, qy, qz, qw } = this;
		const tx = 2 * (qy * z - qz * y);
		const ty = 2 * (qz * x - qx * z);
		const tz = 2 * (qx * y - qy * x);
		return Math.hypot(
			Math.max(0, Math.abs(x + qw * tx + qy * tz - qz * ty) - this.halfX),
			Math.max(0, Math.abs(y + qw * ty + qz * tx - qx * tz) - this.halfY),
			Math.max(0, Math.abs(z + qw * tz + qx * ty - qy * tx) - this.halfZ)
		);
	}

	/** Reject fog outside the camera frustum before it can consume a shader slot. */
	public visible(planes: Float32Array): boolean {
		const { qx, qy, qz, qw } = this;
		for (let i = 0; i < planes.length; i += 4) {
			const x = planes[i];
			const y = planes[i + 1];
			const z = planes[i + 2];
			const distance = this.x * x + this.y * y + this.z * z + planes[i + 3];
			if (distance >= 0) {
				continue;
			}

			let extent = this.radius;
			if (extent === 0) {
				const tx = 2 * (qy * z - qz * y);
				const ty = 2 * (qz * x - qx * z);
				const tz = 2 * (qx * y - qy * x);
				extent =
					Math.abs(x + qw * tx + qy * tz - qz * ty) * this.halfX +
					Math.abs(y + qw * ty + qz * tx - qx * tz) * this.halfY +
					Math.abs(z + qw * tz + qx * ty - qy * tx) * this.halfZ;
			}
			if (distance < -extent) {
				return false;
			}
		}
		return true;
	}
}
