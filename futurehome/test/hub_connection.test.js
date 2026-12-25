'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  HubConnection,
  HUB_TIMEOUT_MS,
  hubConnectionTopic,
} = require('../dist/ha/hub_connection');

function setup() {
  let now = 1000;
  const published = [];
  const connection = new HubConnection((s) => published.push(s), () => now);
  return { published, connection, advance: (ms) => (now += ms) };
}

test('goes offline only after the timeout, and online with the next state', () => {
  const { published, connection, advance } = setup();
  connection.stateReceived();
  advance(HUB_TIMEOUT_MS - 1);
  connection.check();
  assert.deepEqual(published, ['online']);
  advance(1);
  connection.check();
  connection.check();
  assert.deepEqual(published, ['online', 'offline']);
  connection.stateReceived();
  assert.deepEqual(published, ['online', 'offline', 'online']);
});

test('goes offline when the hub never answers', () => {
  const { published, connection, advance } = setup();
  connection.republish();
  advance(HUB_TIMEOUT_MS);
  connection.check();
  assert.deepEqual(published, ['offline']);
});

test('publishes the status again after the broker has replaced it', () => {
  const { published, connection } = setup();
  connection.stateReceived();
  connection.republish();
  assert.deepEqual(published, ['online', 'online']);
});

test('topic has no characters with a special meaning', () => {
  assert.equal(hubConnectionTopic('192.168.1.2'), 'futurehome/192_168_1_2/connection');
  assert.equal(hubConnectionTopic('a/+#'), 'futurehome/a___/connection');
});
