/**
 * Numeric keys select the same creature in every preset. The asset manager
 * assigns the actual model and movement clip IDs separately in each world.
 */
export const Creature = {
	GreenBlob: 0,
	PinkBlob: 1,
	ChickenBlob: 2,
	CatBlob: 3,
	DogBlob: 4,
	PigeonBlob: 5,
	Mushnub: 6,
	BirbBlob: 7,
	OrcBlob: 8,
	Frog: 9,
	FishBlob: 10,
	CactoroBlob: 11,
	Armabee: 12,
	NinjaBlob: 13,
	Bunny: 14,
	YetiBlob: 15,
	FlyingPigeon: 16,
	AlienBlob: 17,
	WizardBlob: 18,
	MushnubEvolved: 19,
	Glub: 20,
	Cactoro: 21,
	Birb: 22,
	GreenSpikyBlob: 23,
	Orc: 24,
	Alpaking: 25,
	Fish: 26,
	Ninja: 27,
	ArmabeeEvolved: 28,
	MushroomKing: 29,
	Squidle: 30,
	Tribal: 31,
	Ghost: 32,
	Monkroose: 33,
	Dino: 34,
	Hywirl: 35,
	Alien: 36,
	GlubEvolved: 37,
	FlyingTribal: 38,
	Yeti: 39,
	Goleling: 40,
	SkullGhost: 41,
	SkullOrc: 42,
	AlpakingEvolved: 43,
	Dragon: 44,
	Demon: 45,
	BlueDemon: 46,
	FlyingDemon: 47,
	GolelingEvolved: 48,
	DragonEvolved: 49
} as const;

export type Creature = (typeof Creature)[keyof typeof Creature];

const walk = 'CharacterArmature|Walk';
const run = 'CharacterArmature|Run';
const fly = 'CharacterArmature|Fast_Flying';

/** Each entry names a local GLB and the movement clip authored for its rig. */
export const creatures = {
	[Creature.GreenBlob]: { name: 'Green Blob', file: 'green-blob', move: walk },
	[Creature.PinkBlob]: { name: 'Pink Blob', file: 'pink-blob', move: walk },
	[Creature.ChickenBlob]: { name: 'Chicken Blob', file: 'chicken-blob', move: walk },
	[Creature.CatBlob]: { name: 'Cat Blob', file: 'cat-blob', move: walk },
	[Creature.DogBlob]: { name: 'Dog Blob', file: 'dog-blob', move: walk },
	[Creature.PigeonBlob]: { name: 'Pigeon Blob', file: 'pigeon-blob', move: walk },
	[Creature.Mushnub]: { name: 'Mushnub', file: 'mushnub', move: walk },
	[Creature.BirbBlob]: { name: 'Birb Blob', file: 'birb-blob', move: walk },
	[Creature.OrcBlob]: { name: 'Orc Blob', file: 'orc-blob', move: walk },
	[Creature.Frog]: { name: 'Frog', file: 'frog', move: run },
	[Creature.FishBlob]: { name: 'Fish Blob', file: 'fish-blob', move: walk },
	[Creature.CactoroBlob]: { name: 'Cactoro Blob', file: 'cactoro-blob', move: walk },
	[Creature.Armabee]: { name: 'Armabee', file: 'armabee', move: fly },
	[Creature.NinjaBlob]: { name: 'Ninja Blob', file: 'ninja-blob', move: walk },
	[Creature.Bunny]: { name: 'Bunny', file: 'bunny', move: run },
	[Creature.YetiBlob]: { name: 'Yeti Blob', file: 'yeti-blob', move: walk },
	[Creature.FlyingPigeon]: { name: 'Flying Pigeon', file: 'flying-pigeon', move: fly },
	[Creature.AlienBlob]: { name: 'Alien Blob', file: 'alien-blob', move: walk },
	[Creature.WizardBlob]: { name: 'Wizard Blob', file: 'wizard-blob', move: walk },
	[Creature.MushnubEvolved]: { name: 'Mushnub Evolved', file: 'mushnub-evolved', move: walk },
	[Creature.Glub]: { name: 'Glub', file: 'glub', move: fly },
	[Creature.Cactoro]: { name: 'Cactoro', file: 'cactoro', move: run },
	[Creature.Birb]: { name: 'Birb', file: 'birb', move: run },
	[Creature.GreenSpikyBlob]: { name: 'Green Spiky Blob', file: 'green-spiky-blob', move: walk },
	[Creature.Orc]: { name: 'Orc', file: 'orc', move: run },
	[Creature.Alpaking]: { name: 'Alpaking', file: 'alpaking', move: fly },
	[Creature.Fish]: { name: 'Fish', file: 'fish', move: run },
	[Creature.Ninja]: { name: 'Ninja', file: 'ninja', move: run },
	[Creature.ArmabeeEvolved]: { name: 'Armabee Evolved', file: 'armabee-evolved', move: fly },
	[Creature.MushroomKing]: { name: 'Mushroom King', file: 'mushroom-king', move: run },
	[Creature.Squidle]: { name: 'Squidle', file: 'squidle', move: fly },
	[Creature.Tribal]: { name: 'Tribal', file: 'tribal', move: run },
	[Creature.Ghost]: { name: 'Ghost', file: 'ghost', move: fly },
	[Creature.Monkroose]: { name: 'Monkroose', file: 'monkroose', move: run },
	[Creature.Dino]: { name: 'Dino', file: 'dino', move: run },
	[Creature.Hywirl]: { name: 'Hywirl', file: 'hywirl', move: fly },
	[Creature.Alien]: { name: 'Alien', file: 'alien', move: run },
	[Creature.GlubEvolved]: { name: 'Glub Evolved', file: 'glub-evolved', move: fly },
	[Creature.FlyingTribal]: { name: 'Flying Tribal', file: 'flying-tribal', move: fly },
	[Creature.Yeti]: { name: 'Yeti', file: 'yeti', move: run },
	[Creature.Goleling]: { name: 'Goleling', file: 'goleling', move: fly },
	[Creature.SkullGhost]: { name: 'Skull Ghost', file: 'skull-ghost', move: fly },
	[Creature.SkullOrc]: { name: 'Skull Orc', file: 'skull-orc', move: run },
	[Creature.AlpakingEvolved]: { name: 'Alpaking Evolved', file: 'alpaking-evolved', move: fly },
	[Creature.Dragon]: { name: 'Dragon', file: 'dragon', move: fly },
	[Creature.Demon]: { name: 'Demon', file: 'demon', move: run },
	[Creature.BlueDemon]: { name: 'Blue Demon', file: 'blue-demon', move: run },
	[Creature.FlyingDemon]: { name: 'Flying Demon', file: 'flying-demon', move: fly },
	[Creature.GolelingEvolved]: { name: 'Goleling Evolved', file: 'goleling-evolved', move: fly },
	[Creature.DragonEvolved]: { name: 'Dragon Evolved', file: 'dragon-evolved', move: fly }
} satisfies Record<Creature, { name: string; file: string; move: string }>;

/** Keep model registration independent of the order in which the campaign uses them. */
export const roster = Object.values(Creature);

/** Uniform scale for the model and its distance from the road to the model origin. */
export const BOSS_SCALE = 3.5;
