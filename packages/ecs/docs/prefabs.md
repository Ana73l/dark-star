# Prefabs

A **prefab** describes how to create an [entity](entities.md). It groups the entity’s [components](components.md), their initial values, and any related entities that should spawn with it. For example, every guard in a patrol can start with the same health and equipment, while each guard has a different position.

## Define a prefab

A guard needs a position, health, and a tag that identifies it to guard systems. Pass each component to `.with()` once. A data component can also take an object with starting values.

```js
import { component, f32, prefab, tag, u32 } from '@dark-star/ecs';

const Position = component({ x: f32, y: f32 });
const Health = component({ current: u32, max: u32 });
const Guard = tag();

const Sentry = prefab()
	.with(Guard)
	.with(Position)
	.with(Health, { current: 100, max: 100 });
```

The position starts at the origin because omitted numeric fields start at zero. Each sentry gets its own health, so damaging one leaves the others at full health.

Register the individual components and relationships with the [world](world.md). A prefab needs no registration or world-specific ID. Declare it once so the ECS can reuse the same storage layout across spawns.

## Spawn and override values

Use `commands.spawn(Sentry)` when the defaults already describe the entity. To place a wounded guard at the gate, select the components that need changes and write their fields in the initializer.

```js
import { EntityCommands, system } from '@dark-star/ecs';

const guardGate = system([EntityCommands], (commands) => {
	commands.spawn(Sentry);
	commands.spawn(Sentry, [Health, Position], (health, position) => {
		health.current = 40;
		position.x = 12;
		position.y = 5;
	});
});
```

The initializer receives writable views in **selection order**. The second guard keeps `health.max` at 100 because defaults apply before the initializer runs. Select only data components and keep the views inside the synchronous callback.

A single spawn returns a temporary ID for the root. Use it for further [commands](commands.md#use-a-temporary-id) in the same buffer. Systems can query the new entities once the world commits the commands.

## Spawn a group

A patrol can use one batch to space guards along a wall. The final callback argument is the zero-based index within that call, so the four guards start at X coordinates 0, 3, 6, and 9.

```js
const patrolWall = system([EntityCommands], (commands) => {
	commands.spawn(4, Sentry, [Position], (position, index) => {
		position.x = index * 3;
	});
});
```

Use `commands.spawn(4, Sentry)` to keep all defaults. Bulk spawns return `void`. If an initializer throws, the earlier completed instances remain queued.

## Create variants

A veteran can share the sentry’s components while starting with more health and a shield. Each builder call returns a new prefab, so existing spawns and the original recipe stay unchanged.

```js
const Shield = component({ points: u32 });

const Veteran = Sentry
	.set(Health, { current: 150, max: 150 })
	.with(Shield, { points: 50 })
	.meta({ name: 'Veteran', displayName: 'Veteran guard' });

const WoundedVeteran = Veteran
	.without(Shield)
	.set(Health, { current: 30 });
```

`.set()` updates just the supplied fields on an existing component. The wounded veteran still has a maximum health of 150. Use `.without()` to remove a component or tag and any defaults associated with it.

`.meta()` accepts `name`, `displayName`, and `description`. Set metadata after composing a variant because each variant starts with its own metadata. Metadata belongs to the descriptor and takes up no space on spawned entities.

## Spawn related entities

A tower can have a turret that rotates independently. Give the turret its own prefab, then use a [relationship](relationships.md) to link it to the tower. Each tower gets a new turret and a link to the correct tower, even in a bulk spawn.

```js
import { from, relationship } from '@dark-star/ecs';

const Aim = component({ yaw: f32 });
const PartOf = relationship({ slot: u32 })
	.exclusive()
	.destroyWithTarget()
	.pageCapacity(2);

const Turret = prefab()
	.with(Aim)
	.with(Health, { current: 50, max: 50 });

const Tower = prefab()
	.with(Position)
	.with(PartOf.incoming(), Turret, { slot: 1 });

const placeTowers = system([EntityCommands], (commands) => {
	commands.spawn(2, Tower, [Position, from(Turret, Aim, Health)], (position, aim, health, i) => {
		position.x = i * 10;
		aim.yaw = i * Math.PI;
		health.current = 40;
	});
});
```

The tower is the **root**. `PartOf.incoming()` places `PartOf(towerId)` on the turret, with `slot` stored on the link. Destroying a live tower also destroys its turret because `PartOf` declares `.destroyWithTarget()`. Cancelling a queued root before commit cancels the entire spawn.

### Choose the direction

The direction describes where the relationship lives relative to the prefab being defined. The entity holding the pair is its source.

| Declaration on the root | Source | Target |
| --- | --- | --- |
| `.with(PartOf.incoming(), Turret)` | New turret | Root tower |
| `.with(EquippedWith.outgoing(), ShieldItem)` | Root guard | New shield |

For example, a guard can carry an item that has its own durability. With an exclusive outgoing relationship, changing the equipment on a variant replaces the earlier target before spawning.

```js
const EquippedWith = relationship()
	.exclusive();
const Durability = component({ points: u32 });
const ShieldItem = prefab()
	.with(Durability, { points: 20 });
const IronShield = ShieldItem.set(Durability, { points: 60 });

const GuardWithShield = Sentry.with(EquippedWith.outgoing(), ShieldItem);
const GuardWithIronShield = GuardWithShield.with(EquippedWith.outgoing(), IronShield);
```

Each `GuardWithIronShield` creates only the iron shield. A non-exclusive relationship can have several targets. Multiple incoming links can also use an exclusive relationship because each related entity has its own source ID.

If a turret already declares an exclusive outgoing `PartOf` link, mounting it with `PartOf.incoming()` gives it the new tower as its owner. The previous owner and its parts are never created.

To link to an *existing* entity, attach a pair with its live ID using [commands](commands.md#attach-or-detach-components).

### Select a related part

`from(Turret, Aim, Health)` supplies two separate arguments at that position in the selection. It looks up the exact descriptor anywhere below the root, so a deeply nested part can be initialized directly.

Reusing a prefab twice creates two independent parts. When both need individual overrides, give each a distinct descriptor so `from()` can identify it unambiguously.

```js
const LeftTurret = Turret.set(Aim, { yaw: -0.5 });
const RightTurret = Turret.set(Aim, { yaw: 0.5 });
const TwinTower = prefab()
	.with(Position)
	.with(PartOf.incoming(), LeftTurret, { slot: 1 })
	.with(PartOf.incoming(), RightTurret, { slot: 2 });

const placeBattery = system([EntityCommands], (commands) => {
	commands.spawn(TwinTower, [from(RightTurret, Health)], (health) => {
		health.current = 25;
	});
});
```

Selecting a missing or repeated descriptor is an error. For a frequently used selection, keep the `from()` result alongside the prefab so subsequent spawns can reuse its mapping.

## Query a prefab

A sentry and a veteran both qualify for a guard health check. `Sentry.select()` requires the root’s components and lets entities with extra components match. This also includes guards created independently with the same components.

```js
import { Entity, read } from '@dark-star/ecs';

const reportWounded = Sentry
	.select(Entity, read(Health))
	.system((rows) => {
		for (const [count, ids, health] of rows) {
			for (let row = 0; row < count; row++) {
				if (health.current[row] < health.max[row]) {
					console.log('Wounded guard', ids[row]);
				}
			}
		}
	});

const unshielded = Sentry
	.query()
	.without(Shield)
	.select(read(Position));
```

A prefab query matches the current root component set. It ignores default values, related prefabs, and which recipe created an entity. Add a tag to identify a specific group, or use a [relationship query](relationships.md) when a system needs to follow a link.
