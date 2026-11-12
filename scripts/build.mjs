// Construit l'interface (Vite) puis empaquette l'API et le worker (esbuild).
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

execSync('npm run build -w @learning-labs/web', { stdio: 'inherit' });

for (const app of ['api', 'worker']) {
  const pkg = JSON.parse(readFileSync(`apps/${app}/package.json`, 'utf8'));
  // Les paquets npm restent externes ; le code des workspaces @learning-labs/* est embarqué.
  const external = Object.keys(pkg.dependencies ?? {}).filter((d) => !d.startsWith('@learning-labs/'));
  await build({
    entryPoints: [`apps/${app}/src/main.ts`],
    outfile: `apps/${app}/dist/main.js`,
    bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: true, external,
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  console.log(`✔ apps/${app}/dist/main.js`);
}
