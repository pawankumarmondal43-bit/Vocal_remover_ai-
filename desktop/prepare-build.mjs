import { build } from 'esbuild';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

async function main() {
  const rootDist = path.join(rootDir, 'dist');
  const desktopDist = path.join(__dirname, 'dist');

  if (!fs.existsSync(rootDist)) {
    throw new Error('Root dist/ directory not found. Run "npm run build" in the repository root first.');
  }

  // 1. Copy compiled Vite frontend into desktop/dist
  fs.rmSync(desktopDist, { recursive: true, force: true });
  fs.cpSync(rootDist, desktopDist, { recursive: true, force: true });

  // 2. Bundle server.ts into desktop/server-bundle.mjs (production ESM)
  await build({
    entryPoints: [path.join(rootDir, 'server.ts')],
    outfile: path.join(__dirname, 'server-bundle.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    external: [
      'express',
      'multer',
      'dotenv',
      'dotenv/config',
      'onnxruntime-node',
      '@google/genai',
      'vite',
      'ffmpeg-static',
    ],
  });

  // 3. Copy 512x512 app icon for electron-builder's built-in Windows .ico generator
  const buildDir = path.join(__dirname, 'build');
  fs.mkdirSync(buildDir, { recursive: true });
  const pngSource = path.join(rootDir, 'public', 'pwa-512x512.png');
  const pngTarget = path.join(buildDir, 'icon.png');
  if (fs.existsSync(pngSource)) {
    fs.copyFileSync(pngSource, pngTarget);
  }

  console.log('Desktop build assets prepared successfully.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
