'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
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
  addon = startAddon(ha);
  await waitFor(() => ha.topics[CONNECTION] === 'online', 'the hub connection');
  await waitFor(() => ha.topics[`${PREFIX}_hub/config`], 'the hub device');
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

test('a thermostat shows whether it is heating, based on its power meter', () => {
  const climate = component(2, addr('thermostat', '6_1'));
  assert.equal(climate.act_t, `${PREFIX}_2/state`);
  assert.ok(climate.act_tpl.includes(addr('meter_elec', '6_1')));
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
