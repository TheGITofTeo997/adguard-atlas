import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { commands, parseArgs } from '../scripts/verify-container-build.mjs';

test('defaults to a dry matrix; explicit single-platform execution only', () => {
  assert.deepEqual(parseArgs([]), { execute: false, platforms: ['linux/amd64','linux/arm64'] });
  assert.deepEqual(parseArgs(['--platform=linux/arm64','--execute']), { execute: true, platforms: ['linux/arm64'] });
  for (const opts of [['--push'], ['--platform=linux/arm'], ['--execute','--execute'], ['--platform=linux/arm64','--platform=linux/amd64']])
    assert.throws(() => parseArgs(opts));
});

test('plan builds local tags and smoke-tests the exact image without external access', () => {
  for (const platform of parseArgs([]).platforms) {
    const { build, smoke, inspect } = commands(platform, 'test', '/approved/context');
    const tag = build[build.indexOf('--tag')+1];
    assert.equal(build.at(-1), '/approved/context');
    assert(build.includes('--load') && !build.includes('--push'));
    assert.equal(inspect.at(-1), tag);
    assert(smoke.includes(tag) && smoke.includes('--pull=never') && smoke.includes('--network=none'));
    for (const x of ['--read-only','--cap-drop=ALL','--user=node','--security-opt=no-new-privileges']) assert(smoke.includes(x));
    for (const x of ['--privileged','--mount','--env-file','--publish','--volume','-v','-p']) assert(!smoke.includes(x));
    assert(smoke.at(-1).includes(platform.endsWith('amd64') ? '"x64"' : '"arm64"'));
    assert(smoke.at(-1).includes('./docker/check-runtime.mjs'));
  }
});

test('default CLI needs no Docker on PATH and never prints PASS', () => {
  const script = fileURLToPath(new URL('../scripts/verify-container-build.mjs', import.meta.url));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const r = spawnSync(process.execPath, [script], { env: { ...env, PATH: '' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY RUN ONLY/);
  assert.match(r.stdout, /Source fixture SHA256: [a-f0-9]{64}/);
  assert.match(r.stdout, /linux\/arm64/);
  assert.match(r.stdout, /linux\/amd64/);
  assert.doesNotMatch(r.stdout, /PASS/);
});
