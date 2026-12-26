import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function collectTsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'android' || entry.startsWith('.')) {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (['.ts', '.tsx'].includes(extname(entry))) {
      results.push(full);
    }
  }
  return results;
}

const files = [
  ...collectTsFiles(join(REPO_ROOT, 'apps')),
  ...collectTsFiles(join(REPO_ROOT, 'packages')),
];

const errors = [];

const EXPLICIT_ANY_RE = /(?::\s*any\b|\bas\s+any\b|<any>|Array<any>|Promise<any>)/;
const SKIP_ONLY_RE = /\b(?:describe|it|test)\.(?:skip|only)\s*\(/;
const GEMINI_URL_KEY_RE = /generativelanguage\.googleapis\.com[^\n]*\?key=/;

for (const filePath of files) {
  const rel = relative(REPO_ROOT, filePath).replaceAll('\\', '/');
  const content = readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) continue;

    if (EXPLICIT_ANY_RE.test(line)) {
      errors.push(`${rel}:${i + 1}: Utilisation explicite de \`any\` interdite`);
    }
    if (line.includes('dangerouslySetInnerHTML')) {
      errors.push(`${rel}:${i + 1}: \`dangerouslySetInnerHTML\` interdit`);
    }
    if (GEMINI_URL_KEY_RE.test(line)) {
      errors.push(`${rel}:${i + 1}: Clé Gemini exposée dans query string (?key=)`);
    }
    if (/\.test\.(?:ts|tsx)$/.test(rel) && SKIP_ONLY_RE.test(line)) {
      errors.push(`${rel}:${i + 1}: Test .skip() ou .only() interdit`);
    }
  }
}

const sharedIndexText = readFileSync(join(REPO_ROOT, 'packages/shared/src/index.ts'), 'utf8');
const buildVersionMatch = /export const CLAIRFLUX_BUILD_VERSION = '([0-9.]+)'/.exec(sharedIndexText);
const expectedBuildVersion = buildVersionMatch?.[1];
if (!expectedBuildVersion) {
  errors.push('packages/shared/src/index.ts: CLAIRFLUX_BUILD_VERSION introuvable');
} else {
  const webDockerfileText = readFileSync(join(REPO_ROOT, 'apps/web/Dockerfile'), 'utf8');
  const webDockerfileVer = /ARG VITE_APP_VERSION=([0-9.]+)/.exec(webDockerfileText)?.[1];
  if (webDockerfileVer !== expectedBuildVersion) {
    errors.push(
      `apps/web/Dockerfile: VITE_APP_VERSION=${webDockerfileVer ?? 'absent'} != ${expectedBuildVersion}`,
    );
  }

  const composeText = readFileSync(join(REPO_ROOT, 'docker-compose.yml'), 'utf8');
  const composeVersions = [...composeText.matchAll(/VITE_APP_VERSION:-\s*([0-9.]+)/g)].map(
    (m) => m[1],
  );
  if (
    composeVersions.length < 2 ||
    composeVersions.some((v) => v !== expectedBuildVersion)
  ) {
    errors.push(
      `docker-compose.yml: versions VITE_APP_VERSION (${composeVersions.join(', ')}) != ${expectedBuildVersion}`,
    );
  }

  for (const pkgRel of [
    'package.json',
    'packages/shared/package.json',
    'apps/api/package.json',
    'apps/sync-worker/package.json',
    'apps/web/package.json',
  ]) {
    const pkgJson = JSON.parse(readFileSync(join(REPO_ROOT, pkgRel), 'utf8'));
    if (pkgJson.version !== expectedBuildVersion) {
      errors.push(`${pkgRel}: version=${pkgJson.version} != ${expectedBuildVersion}`);
    }
  }
}

if (errors.length > 0) {
  console.error('Échec lint statique ClairFlux :');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`lint-static OK (${files.length} fichiers TS/TSX vérifiés, 0 violation).`);
