# Renderer integrations

Keep asset paths and numeric IDs in the asset manager and let the renderer's loaders decode each file. A store can hold Three.js model roots, Babylon.js asset containers, or browser images depending on the loaders you register. Each extension has one loader per manager, so choose the loader group for the renderer that owns those assets.

## Three.js

Install `three` in the application that loads and renders the models.

```sh
npm install three
```

```sh
pnpm add three
```

Use the glTF scene root and the FBX model root as values in the same store. This example loads static models. [Three.js GLTFLoader](https://threejs.org/docs/pages/GLTFLoader.html) · [Three.js FBXLoader](https://threejs.org/docs/pages/FBXLoader.html)

**`three-models.mjs`**

```js
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const registerThreeModels = (assets) => {
	const gltfLoader = new GLTFLoader();
	const fbxLoader = new FBXLoader();
	const gltf = {
		async load(url) {
			const model = await gltfLoader.loadAsync(url.href);
			return model.scene;
		}
	};

	return assets.addLoaders({
		glb: gltf,
		gltf,
		fbx: { load: (url) => fbxLoader.loadAsync(url.href) }
	});
};
```

**`three-app.mjs`**

```js
import { AssetManager } from '@dark-star/assets';
import { Scene } from 'three';
import { registerThreeModels } from './three-models.mjs';

const scene = new Scene();
const assets = new AssetManager();
const models = registerThreeModels(assets);
const ids = assets.register({
	models: {
		rover: '/assets/rover.glb',
		tower: '/assets/tower.fbx'
	}
});

await assets.preload(ids.models);

for (const id of Object.values(ids.models)) {
	const model = models.get(id);
	if (model) {
		scene.add(model);
	}
}
```

For models that you unload during play, provide a `dispose(model)` hook on the loader. Remove the model from the scene and release the geometries, materials, and textures that it owns. Keep shared resources alive while other objects use them. [Three.js cleanup](https://threejs.org/manual/pages/cleanup.html)

## Babylon.js

Add the core and loader packages to the application that owns your Babylon scene.

```sh
npm install @babylonjs/core @babylonjs/loaders
```

```sh
pnpm add @babylonjs/core @babylonjs/loaders
```

Register Babylon's importers and use `LoadAssetContainerAsync()` to prepare models for your scene. The store holds an `AssetContainer` until the application adds it to the scene or unloads it. [Babylon.js file loaders](https://doc.babylonjs.com/features/featuresDeepDive/importers/loadingFileTypes/) · [Asset containers](https://doc.babylonjs.com/features/featuresDeepDive/importers/assetContainers/)

**`babylon-models.mjs`**

```js
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader';
import { registerBuiltInLoaders } from '@babylonjs/loaders/dynamic';

export const registerBabylonModels = (assets, scene) => {
	registerBuiltInLoaders();

	const gltf = {
		load: (url) => LoadAssetContainerAsync(url.href, scene),
		dispose(container) {
			container.dispose();
		}
	};

	return assets.addLoaders({ glb: gltf, gltf });
};
```

Pass the scene from your Babylon setup when registering the loaders.

```js
import { AssetManager } from '@dark-star/assets';
import { registerBabylonModels } from './babylon-models.mjs';
import { scene } from './scene.mjs';

const assets = new AssetManager();
const models = registerBabylonModels(assets, scene);
const ids = assets.register({ models: { rover: '/assets/rover.glb' } });

await assets.load(ids.models.rover);
const rover = models.get(ids.models.rover);
rover?.addAllToScene();
```

## Canvas 2D

Use a shared image loader to decode PNG and WebP files to `ImageBitmap` values. Close the bitmap in the disposal hook so unloading an image releases its graphical resources. [Image decoding](https://developer.mozilla.org/en-US/docs/Web/API/Window/createImageBitmap) · [ImageBitmap cleanup](https://developer.mozilla.org/en-US/docs/Web/API/ImageBitmap/close)

```js
import { AssetManager } from '@dark-star/assets';

const assets = new AssetManager();
const bitmap = {
	async load(url) {
		const response = await fetch(url);
		if (!response.ok) {
			throw new Error(`Failed to load ${url} (${response.status})`);
		}

		return createImageBitmap(await response.blob());
	},
	dispose(image) {
		image.close();
	}
};

const images = assets.addLoaders({ png: bitmap, webp: bitmap });
const ids = assets.register({ sprites: { marker: '/assets/marker.png' } });

await assets.load(ids.sprites.marker);
const marker = images.get(ids.sprites.marker);
const overlay = document.querySelector('#overlay');
const context = overlay?.getContext('2d');
if (marker && context) {
	context.drawImage(marker, 16, 16);
}
```

The example draws to a canvas with the ID `overlay`.

## Use the loaders in an ECS world

Call the renderer's registration function from a resource factory that depends on `Assets`. Place one of these store resources in your world bootstrap alongside `AssetsPlugin`. The Babylon example takes the renderer's scene from your application's `BabylonScene` resource.

```js
import { Assets } from '@dark-star/assets/ecs';
import { resource } from '@dark-star/ecs';
import { registerBabylonModels } from './babylon-models.mjs';
import { BabylonScene } from './babylon-scene.mjs';
import { registerThreeModels } from './three-models.mjs';

export const ThreeModelAssets = resource(
	[Assets],
	registerThreeModels,
	{ conflictsWith: (other, access) => Assets.conflictsWith(other, access) }
);

export const BabylonModelAssets = resource(
	[Assets, BabylonScene],
	registerBabylonModels,
	{ conflictsWith: (other, access) => Assets.conflictsWith(other, access) }
);
```

Register paths through the world-local manager and put their IDs into `Mesh.asset` when spawning renderable entities. A rendering system can declare `read(ThreeModelAssets)` or `read(BabylonModelAssets)` and pass an ID from its mesh column to `models.get(mesh.asset[row])`. The same component field works with either backend. [Render components](/dark-star/plugins/render-components/) · [Assets plugin setup](/dark-star/plugins/assets/)
