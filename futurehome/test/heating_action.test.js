'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { deriveHeatingStatus } = require('../dist/ha/heating_action');

/** Follows a thermostat through a series of [mode, power]. */
function follow(...steps) {
  let seen = false;
  return steps.map(([mode, power]) => {
    const status = deriveHeatingStatus(mode, power, seen);
    seen = status.heatingElement;
    return status.action;
  });
}

test('floor heating cable, with the power use of a real Z-TRM3', () => {
  assert.deepEqual(
    follow(['heat', 0.2], ['heat', 880.7], ['heat', 0.34], ['off', 0.2], ['heat', 0]),
    [null, 'heating', 'idle', 'off', 'idle'],
  );
});

test('water-based heating is never said to be idle', () => {
  assert.deepEqual(follow(['heat', 0.2], ['heat', 2], ['heat', 0]), [null, null, null]);
});

test('a circulation pump shows heating, but not idle', () => {
  assert.deepEqual(follow(['heat', 30], ['heat', 0.2]), ['heating', null]);
});

test('cooling and automatic modes are unknown, even with high power', () => {
  assert.deepEqual(follow(['cool', 900], ['auto', 900], ['heat', 0.2]), [null, null, null]);
});

test('missing values are unknown', () => {
  assert.deepEqual(follow([undefined, 900], ['heat', undefined]), [null, null]);
});
