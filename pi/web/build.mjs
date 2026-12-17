import { build } from 'esbuild';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

// esbuild runs a Go subprocess. Keep its GC target independent of host RAM.
process.env.GOMAXPROCS ??= '1';
process.env.GOMEMLIMIT ??= '128MiB';
const source = resolve('../../apps/web/src');
const { dependencies } = JSON.parse(await readFile('package.json', 'utf8'));

await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['app.tsx'],
  outfile: 'dist/app.js',
  bundle: true,
  minify: true,
  legalComments: 'inline',
  target: 'es2022',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  inject: ['./uuid.ts'],
  alias: {
    // Resolve shared imports from this build's locked dependency set, even when
    // apps/web has a separate pnpm install. In particular React must be unique.
    ...Object.fromEntries(Object.keys(dependencies).map((name) => [name, name])),
    '@': source,
    '@growboss/contracts': resolve('../../packages/contracts/src/index.ts'),
    'next/link': './navigation.tsx',
    'next/navigation': './navigation.tsx',
    'next/image': './image.tsx',
    '@mui/material-nextjs/v15-appRouter': './navigation.tsx',
  },
  plugins: [
    {
      name: 'pi-dashboard',
      setup(build) {
        build.onResolve({ filter: /^@mui\/icons-material$/ }, () => ({
          path: resolve('icons.ts'),
        }));
        // Use the native service's health check in place of the Docker monitor.
        build.onResolve({ filter: /^\.\/container-uptime$/ }, () => ({
          path: resolve('controller.tsx'),
        }));
      },
    },
  ],
  logLevel: 'info',
});
await cp('../../apps/web/public/plants', 'dist/plants', { recursive: true });
await cp('index.html', 'dist/index.html');
for (const name of ['app.js', 'app.css']) {
  await pipeline(
    createReadStream('dist/' + name),
    createGzip({ level: 9 }),
    createWriteStream('dist/' + name + '.gz'),
  );
}
