import { cpSync, readFileSync } from 'node:fs';

import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src'],
  outDir: 'dist',
  splitting: false,
  sourcemap: true,
  clean: true,
  minify: true,
  format: ['cjs', 'esm'],
  onSuccess: async () => {
    cpSync('src/utils/translations', 'dist/translations', { recursive: true });
  },
  // This campaign policy is imported as structured data, not a filepath.
  // Preserve the existing asset-file loader for all other JSON/YAML files.
  esbuildPlugins: [
    {
      name: 'campaign-opt-out-defaults-json',
      setup(build) {
        build.onLoad({ filter: /[\\/]campaigns[\\/]opt-out-line-defaults\.json$/ }, ({ path }) => ({
          contents: readFileSync(path, 'utf8'),
          loader: 'json',
        }));
      },
    },
  ],
  loader: {
    '.json': 'file',
    '.yml': 'file',
  },
});
