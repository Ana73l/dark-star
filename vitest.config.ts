import { resolve } from 'node:path';

import { defineConfig } from 'vitest/config';

const testFiles = ['packages/**/?(*.)+(test).ts', 'examples/ecs/tower-defense/tests/*.test.ts'];

export default defineConfig({
	resolve: {
		extensions: ['.mts', '.ts', '.tsx', '.mjs', '.js', '.jsx', '.json'],
		alias: {
			'#ecs-worker-source': resolve(__dirname, 'packages/ecs/src/threads/ecs-worker-source.ts'),
			'@dark-star/misc': resolve(__dirname, 'packages/misc/src/index.ts'),
			'@dark-star/schema': resolve(__dirname, 'packages/schema/src/index.ts'),
			'@dark-star/entities/internal': resolve(__dirname, 'packages/entities/src/storage/registry.ts'),
			'@dark-star/entities': resolve(__dirname, 'packages/entities/src/index.ts'),
			'@dark-star/threads': resolve(__dirname, 'packages/threads/src/index.ts'),
			'@dark-star/web-worker': resolve(__dirname, 'packages/web-worker/src/index.ts'),
			'@dark-star/ecs': resolve(__dirname, 'packages/ecs/src/index.ts'),
			'@dark-star/solid': resolve(__dirname, 'packages/solid/src/index.ts'),
			'@dark-star/assets/ecs': resolve(__dirname, 'packages/assets/src/ecs/index.ts'),
			'@dark-star/assets': resolve(__dirname, 'packages/assets/src/index.ts'),
			'@dark-star/graphics': resolve(__dirname, 'packages/plugins/graphics/src/index.ts'),
			'@dark-star/render': resolve(__dirname, 'packages/plugins/render/src/index.ts'),
			'@dark-star/geometry2': resolve(__dirname, 'packages/plugins/geometry2/src/index.ts'),
			'@dark-star/geometry3': resolve(__dirname, 'packages/plugins/geometry3/src/index.ts'),
			'@dark-star/input': resolve(__dirname, 'packages/plugins/input/src/index.ts'),
			'@dark-star/kinematics2': resolve(__dirname, 'packages/plugins/kinematics2/src/index.ts'),
			'@dark-star/kinematics3': resolve(__dirname, 'packages/plugins/kinematics3/src/index.ts'),
			'@dark-star/spatial': resolve(__dirname, 'packages/plugins/spatial/src/index.ts'),
			'@dark-star/transforms2': resolve(__dirname, 'packages/plugins/transforms2/src/index.ts'),
			'@dark-star/transforms3': resolve(__dirname, 'packages/plugins/transforms3/src/index.ts')
		}
	},
	test: {
		environment: 'node',
		include: testFiles,
		environmentMatchGlobs: [['packages/ecs/**', 'node']],
		coverage: {
			include: ['packages/*/src/**/*.ts'],
			reporter: ['text']
		}
	}
});
