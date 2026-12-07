import { execFileSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const tsc = path.join('node_modules', '.bin', 'tsc');
execFileSync(tsc, ['-p', 'tsconfig.json'], { stdio: 'inherit' });
execFileSync(tsc, ['-p', 'tsconfig.client.json'], { stdio: 'inherit' });
cpSync('src/schema.sql', 'dist/schema.sql');

await esbuild.build({
  entryPoints: ['client/main.ts'],
  bundle: true,
  outfile: 'public/app.js',
  format: 'iife',
  platform: 'browser',
  target: ['safari15', 'chrome100'],
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
});
