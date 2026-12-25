'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  hubState,
  HUB_ID,
  addr,
  sleep,
  waitFor,
  startHub,
  startHomeAssistant,
  startAddon,
} = require('./helpers');

const PREFIX = `homeassistant/device/futurehome_${HUB_ID}`;
const CONNECTION = 'futurehome/127_0_0_1/connection';
const MODE = `${PREFIX}_hub/mode`;
const SWITCH_COMMAND = `${PREFIX}_1${addr('out_bin_switch', '9_1')}/command`;

let hub, ha, addon;

before(async () => {
  hub = await startHub();
  ha = await startHomeAssistant();
  // Left behind by an earlier version
  await ha.publish(`${PREFIX}_14/config`, '{}', { retain: true });
  addon = startAddon(ha);
  await waitFor(() => ha.topics[CONNECTION] === 'online', 'the hub connection');
  await waitFor(() => ha.topics[`${PREFIX}_hub/config`], 'the hub device', 20000);
});
after(async () => {
  await addon?.kill();
  await ha?.stop();
  await hub?.stop();
});
beforeEach(() => {
  if (hub) hub.commands.length = 0;
});

const config = (id) => JSON.parse(ha.topics[`${PREFIX}_${id}/config`]);
const component = (id, uniqueId) =>
  Object.values(config(id).cmps ?? config(id).components).find((c) =>
    (c.uniq_id ?? c.unique_id).endsWith(uniqueId),
  );

test('devices depend on both the hub connection and their own status', () => {
  const c = config(1);
  assert.deepEqual(c.avty, [{ t: CONNECTION }, { t: `${PREFIX}_1/availability` }]);
  assert.equal(c.avty_mode, 'all');
  assert.equal(c.avty_t, undefined);
  assert.equal(component('hub', '_hub_mode').avty_t, CONNECTION);
  assert.equal(component('hub', '_hub_connection').avty_t, undefined);
});

test('values are published before the devices become available', () => {
  const index = (topic) => ha.history.findIndex(([t]) => t === topic);
  assert.ok(index(`${PREFIX}_2/state`) < index(CONNECTION));
});

test('the unpair button is disabled by default', () => {
  assert.equal(component(1, '_delete_button').en, false);
});

test('a thermostat without a reported range allows 5 °C', () => {
  assert.equal(component(2, addr('thermostat', '6_1')).min_temp, 5);
});

test('a thermostat shows whether it is heating, also after a restart', async () => {
  const topic = `${PREFIX}_13/heating/state`;
  assert.equal(component(13, addr('thermostat', '7_1')).act_t, topic);
  const action = () => ha.topics[topic] && JSON.parse(ha.topics[topic]).action;
  hub.sendState();
  await waitFor(() => action() === 'heating', 'heating');

  await addon.kill();
  hubState.heatingPower = 0.2;
  addon = startAddon(ha);
  await waitFor(() => action() === 'idle', 'idle');
  await waitFor(() => ha.topics[CONNECTION] === 'online', 'the hub connection');
  await sleep(4000); // until all devices have been published
});

test('the channels of a thermostat are one device', () => {
  for (const id of [12, 14, 15, 16]) {
    assert.ok(!ha.topics[`${PREFIX}_${id}/config`], `device ${id}`);
  }
  const sensors = [2, 3, 4].map((ch) => component(13, addr('sensor_temp', `7_${ch}`)));
  assert.deepEqual(
    sensors.map((s) => [s.name, s.stat_t, s.en]),
    [
      ['Internal temperature', `${PREFIX}_14/state`, true],
      ['External temperature', `${PREFIX}_15/state`, false],
      ['Floor temperature', `${PREFIX}_16/state`, true],
    ],
  );
});

test('the channels of a Fibaro Single Switch 2 are one device', async () => {
  for (const id of [24, 26]) {
    assert.ok(!ha.topics[`${PREFIX}_${id}/config`], `device ${id}`);
  }
  const output = component(25, addr('out_bin_switch', '11_1'));
  const input = component(25, addr('out_bin_switch', '11_2'));
  assert.equal(output.stat_t, undefined);
  assert.deepEqual(
    [input.name, input.en, input.stat_t],
    ['S2 input', false, `${PREFIX}_26/state`],
  );
  assert.equal(component(25, addr('out_bin_switch', '11_0')), undefined);
  assert.ok(component(25, `${addr('scene_ctrl', '11_0')}_scene_event`));

  await ha.publish(output.cmd_t, 'ON');
  const command = await waitFor(() => hub.commands[0], 'the command');
  assert.equal(command.topic, `pt:j1/mt:cmd${addr('out_bin_switch', '11_1')}`);
});

test('devices of an earlier version are removed before the thermostat is published', () => {
  const index = (topic, empty) =>
    ha.history.findIndex(([t, p]) => t === topic && (p === '') === empty);
  const removed = index(`${PREFIX}_14/config`, true);
  assert.ok(removed >= 0);
  assert.ok(removed < index(`${PREFIX}_13/config`, false));
});

test('the price sensor is ignored without an error', () => {
  assert.doesNotMatch(addon.log, /No handler for service/);
});

test('commands reach the hub', async () => {
  await ha.publish(SWITCH_COMMAND, 'ON');
  const command = await waitFor(() => hub.commands[0], 'the command');
  assert.equal(command.type, 'cmd.binary.set');
  assert.equal(command.val, true);
});

test('a rejected mode is never shown', async () => {
  hub.modeChange = 'reject';
  const start = ha.history.length;
  await ha.publish(`${MODE}/command`, 'away');
  await waitFor(() => hub.commands.length, 'the command');
  await waitFor(() => /Failed to set Futurehome mode/.test(addon.log), 'the error');
  await sleep(200);
  const shown = ha.history.slice(start).filter(([t]) => t === `${MODE}/state`);
  assert.ok(shown.every(([, mode]) => mode === 'home'));
});

test('an accepted mode is shown', async () => {
  hub.modeChange = 'accept';
  await ha.publish(`${MODE}/command`, 'vacation');
  await waitFor(() => ha.topics[`${MODE}/state`] === 'vacation', 'the mode');
});

test('commands sent while the hub is offline are never delivered', async () => {
  await hub.stop();
  await waitFor(() => /No connection to Futurehome/.test(addon.log), 'the hub to be gone');
  await ha.publish(SWITCH_COMMAND, 'ON');
  // Several failed attempts to reconnect must not end the process either
  await sleep(4000);
  assert.equal(addon.exited, false, addon.log);

  hub = await startHub();
  await waitFor(() => /Reconnected to Futurehome/.test(addon.log), 'the reconnect');
  await sleep(1500);
  assert.deepEqual(hub.commands.filter((c) => c.type === 'cmd.binary.set'), []);

  await ha.publish(SWITCH_COMMAND, 'OFF');
  const command = await waitFor(
    () => hub.commands.find((c) => c.type === 'cmd.binary.set'),
    'a new command',
  );
  assert.equal(command.val, false);
});

test('devices become unavailable when the add-on stops', async () => {
  await addon.kill();
  await waitFor(() => ha.topics[CONNECTION] === 'offline', 'the last will');
});
