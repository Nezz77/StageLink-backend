import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

function activeDatabase(container) {
  const value = execFileSync('docker', [
    'exec', container, 'node', '-e', 'process.stdout.write(process.env.DATABASE_URL ?? "")',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return new URL(value);
}

function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

try {
  const [api, worker, envFile] = process.argv.slice(2);
  const settings = parseEnv(readFileSync(envFile, 'utf8'));
  const direct = new URL(settings.DATABASE_URL_UNPOOLED);
  const primary = activeDatabase(api);
  const secondary = activeDatabase(worker);
  const identity = url => [url.hostname, url.port || '5432', url.pathname, url.username].join('|');
  if (settings.NEON_BRANCH !== 'production' ||
      ![primary, direct].every(url => url.protocol === 'postgresql:' && url.hostname.endsWith('.neon.tech') &&
        (!url.port || url.port === '5432') && url.pathname.length > 1 && url.username && url.password) ||
      !primary.hostname.includes('-pooler.') ||
      primary.hostname.replace('-pooler.', '.') !== direct.hostname ||
      direct.pathname !== primary.pathname || direct.username !== primary.username ||
      identity(primary) !== identity(secondary)) {
    throw new Error('Database mismatch');
  }
  const source = {
    STAGELINK_RESTORE_SOURCE_HOST: direct.hostname,
    STAGELINK_RESTORE_SOURCE_DATABASE: decodeURIComponent(direct.pathname.slice(1)),
    STAGELINK_RESTORE_SOURCE_USER: decodeURIComponent(direct.username),
    STAGELINK_RESTORE_SOURCE_PASSWORD: decodeURIComponent(direct.password),
  };
  for (const [key, value] of Object.entries(source)) {
    process.stdout.write(`export ${key}=${shellQuote(value)}\n`);
  }
} catch {
  console.error('The direct Neon production URL must match the database used by the running StageLink API and worker.');
  process.exitCode = 1;
}
