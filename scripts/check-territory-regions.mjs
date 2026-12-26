import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { regionForTerritory } from '../server/territory-regions.js';

const digest = value => createHash('sha256').update(value).digest('hex');

test('maps regions by territory, not by sovereign state or locale', () => {
  for (const [territory, region] of Object.entries({
    ZA: '002', US: '019', BR: '019', GL: '019', GF: '019', PR: '019',
    JP: '142', HK: '142', TW: '142', TR: '142', IT: '150', RU: '150',
    GB: '150', XK: '150', AU: '009', NC: '009', AQ: '010'
  })) {
    assert.equal(regionForTerritory(territory), region, territory);
    assert.equal(regionForTerritory(territory.toLowerCase()), region, territory);
  }
  assert.equal(regionForTerritory('aQ'), '010');
});

test('missing, special, deprecated, grouping and malformed codes are unmapped', () => {
  for (const input of ['ZZ', 'AN', 'SU', 'EU', 'UN', 'QO', 'UK', '001', '019', '',
    ' IT', 'IT\n', 'ita', 'İT', 'ıT', 'constructor', null, undefined, 12, ['IT'], {}, Symbol('IT')]) {
    assert.equal(regionForTerritory(input), null, String(input));
  }
});

test('complete pinned projection matches the source-derived digest and coverage', () => {
  const count = {};
  const rows = [];
  for (const left of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    for (const right of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      const code = left + right;
      const region = regionForTerritory(code);
      if (region === null) continue;
      count[region] = (count[region] ?? 0) + 1;
      rows.push(code + ' ' + region + '\n');
    }
  }
  assert.deepEqual(count, { '002': 62, '019': 57, '142': 51, '150': 53, '009': 33, '010': 1 });
  assert.equal(rows.length, 257);
  assert.equal(digest(rows.join('')), 'a107c434f1695aa32e7ecbc038ea35215bbb430cc4a29cab60b85546fae24b7e');
});

test('distributable mapping includes the exact CLDR 48 Unicode license notice', () => {
  for (const file of ['../server/territory-regions.js', '../public/territory-regions.js']) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const license = source.match(/\/\*\n(UNICODE LICENSE V3\n[\s\S]*?)\*\//)?.[1];
  assert.ok(license);
  assert.equal(digest(license), '5a5c04273162b480e40d2fd6d8b0aaccd2b6c886b4973e161eb4decd4bc03eeb');
  }
});
