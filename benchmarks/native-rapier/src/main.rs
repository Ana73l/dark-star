use std::{env, fs, hint::black_box, time::Instant};

use rapier3d::{prelude::*, rayon, rayon::prelude::*};

#[derive(Clone, Copy)]
struct ColliderState {
	position: [f32; 3],
	extent: f32,
	is_box: bool,
}

struct Motion {
	velocity: [f32; 3],
	hits: u32,
}

#[derive(Clone, Copy)]
struct Contact {
	depth: f64,
	other: u32,
}

impl Contact {
	const EMPTY: Self = Self { depth: 0.0, other: u32::MAX };

	fn select(&mut self, depth: f64, other: u32) {
		if depth > self.depth || (depth == self.depth && other < self.other) {
			*self = Self { depth, other };
		}
	}
}

fn advance(collider: &mut ColliderState, motion: &mut Motion, limit: f64, travel: f64) {
	for axis in 0..3 {
		let position = f64::from(collider.position[axis]) + f64::from(motion.velocity[axis]) * travel;
		let clamped = position.clamp(0.0, limit);
		collider.position[axis] = clamped as f32;
		if clamped != position {
			motion.velocity[axis] *= -1.0;
		}
	}
}

fn separation(a: ColliderState, b: ColliderState) -> [f64; 3] {
	std::array::from_fn(|i| f64::from(a.position[i]) - f64::from(b.position[i]))
}

fn shape_distance(a: ColliderState, b: ColliderState, delta: &mut [f64; 3]) -> (f64, bool) {
	let mut distance = f64::from(a.extent) + f64::from(b.extent);
	let mut radial = !a.is_box && !b.is_box;
	if a.is_box != b.is_box {
		let half = f64::from(if a.is_box { a.extent } else { b.extent });
		let outside = delta.map(|value| value - value.clamp(-half, half));
		if outside.iter().any(|&value| value != 0.0) {
			*delta = outside;
			distance -= half;
			radial = true;
		}
	}
	(distance, radial)
}

fn squared_length([x, y, z]: [f64; 3]) -> f64 {
	x * x + y * y + z * z
}

fn depth(a: ColliderState, b: ColliderState) -> f64 {
	let mut delta = separation(a, b);
	let [x, y, z] = delta.map(f64::abs);
	if x.max(y).max(z) >= f64::from(a.extent) + f64::from(b.extent) {
		return 0.0;
	}
	let (distance, radial) = shape_distance(a, b, &mut delta);
	if radial {
		let squared = squared_length(delta);
		return if squared < distance * distance { distance - squared.sqrt() } else { 0.0 };
	}
	distance - x.max(y).max(z)
}

fn normal(a: ColliderState, b: ColliderState, sign: f64) -> [f64; 3] {
	let mut delta = separation(a, b);
	let (_, radial) = shape_distance(a, b, &mut delta);
	if radial {
		let length = squared_length(delta).sqrt();
		return if length > 0.0 { delta.map(|value| value / length) } else { [sign, 0.0, 0.0] };
	}
	let [x, y, z] = delta.map(f64::abs);
	let axis = if x >= y && x >= z { 0 } else if y >= z { 1 } else { 2 };
	let mut result = [0.0; 3];
	result[axis] = if delta[axis] == 0.0 { sign } else { delta[axis].signum() };
	result
}

fn respond(motion: &mut Motion, poses: &[ColliderState], slot: usize, contact: Contact) {
	let depth = f64::from(contact.depth as f32);
	if depth <= 0.0 {
		return;
	}
	let other = contact.other as usize;
	let [x, y, z] = normal(poses[slot], poses[other], if slot < other { -1.0 } else { 1.0 })
		.map(|value| f64::from(value as f32));
	let [vx, vy, vz] = motion.velocity.map(f64::from);
	let approach = vx * x + vy * y + vz * z;
	let impulse = depth.min(0.16) - approach.min(0.0) * 0.5;
	for (axis, component) in [x, y, z].into_iter().enumerate() {
		motion.velocity[axis] = (f64::from(motion.velocity[axis]) + component * impulse).clamp(-1.0, 1.0) as f32;
	}
	motion.hits += 1;
}

fn milliseconds(start: Instant) -> f64 {
	start.elapsed().as_secs_f64() * 1000.0
}

fn run(input: &[u8], warmup: usize, samples: usize, threads: usize) {
	let side = f64::from_le_bytes(input[..8].try_into().unwrap());
	let travel = f64::from_le_bytes(input[8..16].try_into().unwrap());
	let count = (input.len() - 16) / 32;
	assert_eq!(input.len(), 16 + count * 32);
	let mut poses = Vec::with_capacity(count);
	let mut motions = Vec::with_capacity(count);
	let mut handles = Vec::with_capacity(count);
	let mut world = PhysicsWorld::new();
	world.gravity = Vector::ZERO;
	for (slot, bytes) in input[16..].chunks_exact(32).enumerate() {
		let [x, y, z, radius, vx, vy, vz, is_box] = std::array::from_fn(|axis| {
			f32::from_le_bytes(bytes[axis * 4..axis * 4 + 4].try_into().unwrap())
		});
		let collider = if is_box != 0.0 { ColliderBuilder::cuboid(radius, radius, radius) } else { ColliderBuilder::ball(radius) };
		let handle = world.colliders.insert(collider.sensor(true).translation(Vector::new(x, y, z))
			.active_collision_types(ActiveCollisionTypes::FIXED_FIXED));
		assert_eq!(handle.into_raw_parts().0 as usize, slot);
		handles.push(handle);
		poses.push(ColliderState { position: [x, y, z], extent: radius, is_box: is_box != 0.0 });
		motions.push(Motion { velocity: [vx, vy, vz], hits: 0 });
	}
	let mut contacts = vec![Contact::EMPTY; count];
	let mut vertices = vec![[0.0_f32; 3]; count];
	let limit = side - 0.0001;
	let lower = side * 0.2;
	let upper = side * 0.7;
	let scale = 2.0 / (upper - lower);
	let parallel = threads > 1 && count >= 4096;
	let mut timings = Vec::with_capacity(samples);
	let mut pair_count = 0_u64;
	let mut candidates = 0_u64;
	let mut visible = 0;
	let mut submit_ms = 0.0;
	let mut step_ms = 0.0;
	let mut collect_ms = 0.0;
	for iteration in 0..warmup + samples {
		let start = Instant::now();
		if parallel {
			poses.par_iter_mut().zip(&mut motions).for_each(|(pose, motion)| advance(pose, motion, limit, travel));
		} else {
			poses.iter_mut().zip(&mut motions).for_each(|(pose, motion)| advance(pose, motion, limit, travel));
		}
		let submitted = Instant::now();
		for (&handle, pose) in handles.iter().zip(&poses) {
			world.colliders[handle].set_translation(Vector::from_array(pose.position));
		}
		submit_ms += milliseconds(submitted);
		let stepped = Instant::now();
		world.step();
		step_ms += milliseconds(stepped);
		let collected = Instant::now();
		contacts.fill(Contact::EMPTY);
		for (a, b, intersects) in world.narrow_phase.intersection_pairs() {
			if intersects {
				let a = a.into_raw_parts().0;
				let b = b.into_raw_parts().0;
				candidates += 1;
				let depth = depth(poses[a as usize], poses[b as usize]);
				if depth > 0.0 {
					pair_count += 1;
					contacts[a as usize].select(depth, b);
					contacts[b as usize].select(depth, a);
				}
			}
		}
		collect_ms += milliseconds(collected);
		if parallel {
			motions.par_iter_mut().zip(&contacts).enumerate()
				.for_each(|(slot, (motion, &contact))| respond(motion, &poses, slot, contact));
		} else {
			motions.iter_mut().zip(&contacts).enumerate()
				.for_each(|(slot, (motion, &contact))| respond(motion, &poses, slot, contact));
		}
		visible = 0;
		for pose in &poses {
			let [x, y, z] = pose.position.map(f64::from);
			if x >= lower && x < upper && y >= lower && y < upper && z >= lower && z < upper {
				vertices[visible] = [(scale * (x - lower) - 1.0) as f32, (scale * (y - lower) - 1.0) as f32, u8::from(pose.is_box) as f32];
				visible += 1;
			}
		}
		black_box(&vertices[..visible]);
		if iteration >= warmup {
			timings.push(milliseconds(start));
		}
	}
	let mut checksum = 0_i32;
	let mut contacts_final = 0;
	for (slot, ((pose, motion), contact)) in poses.iter().zip(&motions).zip(&contacts).enumerate() {
		let [x, y, z] = pose.position.map(f64::from);
		let [vx, vy, vz] = motion.velocity.map(f64::from);
		let position_hash = (x * 4096.0) as i32 ^ (y * 16384.0) as i32 ^ (z * 65536.0) as i32;
		let motion_hash = (vx * 32768.0) as i32 ^ (vy * 4096.0) as i32 ^ (vz * 2048.0) as i32;
		let collided = (contact.depth as f32) > 0.0;
		let other = if collided { contact.other } else { u32::MAX };
		checksum ^= ((slot + 1) as i32).wrapping_mul(position_hash ^ motion_hash ^ other as i32 ^ motion.hits as i32);
		contacts_final += usize::from(collided);
	}
	timings.sort_by(f64::total_cmp);
	let p50 = (timings[(samples - 1) / 2] + timings[samples / 2]) * 0.5;
	let p95 = timings[(samples * 95).div_ceil(100) - 1];
	let frames = (warmup + samples) as f64;
	println!(concat!("{{\"p50\":{},\"p95\":{},\"threads\":{},\"searchMs\":{},\"submitMs\":{},\"stepMs\":{},",
		"\"collectMs\":{},\"checksum\":{},\"contacts\":{},\"visible\":{},\"candidates\":{},\"actualPairs\":{}}}"),
		p50, p95, rayon::current_num_threads(), (submit_ms + step_ms + collect_ms) / frames,
		submit_ms / frames, step_ms / frames, collect_ms / frames, checksum, contacts_final, visible,
		candidates as f64 / frames, pair_count as f64 / frames);
}

fn main() {
	let args: Vec<_> = env::args().collect();
	assert_eq!(args.len(), 5, "expected fixture, warmup, samples, and thread count");
	let fixture = fs::read(&args[1]).expect("read benchmark fixture");
	let warmup = args[2].parse::<usize>().expect("warmup count");
	let samples = args[3].parse::<usize>().expect("sample count");
	let threads = args[4].parse::<usize>().expect("thread count");
	assert!(samples > 0 && threads > 0);
	rayon::ThreadPoolBuilder::new().num_threads(threads).build().expect("create Rayon pool")
		.install(|| run(&fixture, warmup, samples, threads));
}
