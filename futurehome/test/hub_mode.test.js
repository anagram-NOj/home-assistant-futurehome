const test = require('node:test');
const assert = require('node:assert/strict');
const { extractModeIds } = require('../dist/ha/hub_mode');

const response = (...ids) => ({ val: { param: { mode: ids.map((id) => ({ id })) } } });

test('house modes are shown as home, sleep, away, vacation', () => {
  assert.deepEqual(extractModeIds(response('away', 'home', 'sleep', 'vacation')), [
    'home',
    'sleep',
    'away',
    'vacation',
  ]);
});

test('unknown house modes are kept, after the known ones', () => {
  assert.deepEqual(extractModeIds(response('away', 'guest', 'cabin', 'home')), [
    'home',
    'away',
    'guest',
    'cabin',
  ]);
});
