import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGeographyFilters, compileGeographyFilters, compileGeographyEvaluation } from '../public/geography-filters.js';

const destination = { provenance: 'observed', geoSource: 'MMDB-fixture', asnSource: 'ASN-fixture', countryCode: 'IT', asn: 64500, organization: 'Fixture' };
const query = { timestampMs: 100, instance: 'fixture', client: '192.0.2.1', segment: 'lab', domain: 'EXAMPLE.COM.',
  recordType: 'A', status: 'NOERROR', destinations: [destination] };

test('all dimensions combine with half-open UTC intervals and normalized exact domain', () => {
  const filters = { fromMs: 100, toMs: 101, instance: 'fixture', client: '192.0.2.1', segment: 'lab',
    domain: 'example.com', recordType: 'a', status: 'noerror', country: 'it', asn: 64500, provider: 'Fixture' };
  assert(compileGeographyFilters(filters)(query));
  for (const key of Object.keys(filters)) {
    const changed = { ...query, [key]: undefined };
    if (['fromMs', 'toMs'].includes(key)) changed.timestampMs = NaN;
    if (['country', 'asn', 'provider'].includes(key)) changed.destinations = [];
    assert.equal(compileGeographyFilters(filters)(changed), false, key);
  }
  assert.equal(compileGeographyFilters({toMs: 100})(query), false);
  assert.equal(compileGeographyFilters({domain: 'ample.com'})(query), false);
});

test('invalid, unbounded and unsupported fields fail before matching', () => {
  for (const value of [null, [], { sql: 'raw' }, {country: 'Italy'}, {fromMs: '1'}, {fromMs: 3, toMs: 3},
    {asn: 0}, {asn: 4294967296}, {domain: ''}, {domain: '.'}, {provider: 'a'.repeat(129)}, {client: 'x\ny'}]) {
    assert.throws(() => normalizeGeographyFilters(value), TypeError);
  }
  const input = {country: 'it'};
  const normalized = normalizeGeographyFilters(input);
  assert(Object.isFrozen(normalized));
  assert.equal(input.country, 'it');
});

test('destination conjunction never crosses IPs, guesses territory or accepts inferred geography', () => {
  const match = compileGeographyFilters({country: 'IT', asn: 64500});
  for (const destinations of [[], [null], [{...destination, provenance: 'inferred'}],
    [{...destination, geoSource: null}], [{...destination, countryCode: null, country: 'Italy'}],
    [{...destination, asn: 64501}, {...destination, countryCode: 'FR'}]]) {
    assert.equal(match({...query, destinations}), false);
  }
  assert.equal(match({...query, filtered: true}), false);
  assert(match({...query, destinations: [destination, destination]}));
});

test('empty filter preserves unknown queries and destination evaluation has a fixed budget', () => {
  assert(compileGeographyFilters()({}));
  assert.equal(compileGeographyFilters()(null), false);
  const destinations = Array.from({length: 64}, () => ({...destination, countryCode: 'FR'}));
  destinations.push(destination);
  assert.equal(compileGeographyFilters({country: 'IT'})({...query, destinations}), false);
  assert.equal(destinations.length, 65);
});

test('rich evaluation separates missing evidence, contradictions and answer-budget refusal',()=>{
 const evaluate=compileGeographyEvaluation({country:'IT',asn:64500});
 assert.equal(evaluate(query).state,'match');
 assert.deepEqual(evaluate(query).matchingDestinationIndexes,[0]);
 assert.equal(evaluate({...query,destinations:[{...destination,asnSource:null}]}).state,'unknown');
 assert.equal(evaluate({...query,destinations:[{...destination,countryCode:'FR',asnSource:null}]}).state,'no-match');
 assert.equal(evaluate({...query,destinations:Array(65).fill(destination)}).state,'budget-exceeded');
 assert.equal(evaluate({...query,destinations:[null]}).state,'unknown');
 assert.equal(compileGeographyEvaluation({client:'fixture'})({}).state,'unknown');
});
