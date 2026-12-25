'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findThermostatChannels } = require('../dist/ha/thermostat_channels');
const { zTrm3 } = require('./helpers');
const demoDevices = require('../dist/mqtt/demo_data/device.json');

const [root, thermostat, room, external, floor] = zTrm3;
const merged = (devices) => [...findThermostatChannels(devices).mergedIds].sort();
const svc = { addr: '/x', enabled: true, props: {} };

test('all channels of a Z-TRM3 end up on the thermostat', () => {
  const { sensors, mergedIds } = findThermostatChannels(zTrm3);
  assert.deepEqual([...mergedIds].sort(), [12, 14, 15, 16]);
  assert.deepEqual([...sensors.keys()], [13]);
});

test('sensors of a Z-TRM3 are named after the channel', () => {
  const { sensors, mergedIds } = findThermostatChannels(demoDevices);
  assert.deepEqual([...mergedIds].sort(), [165, 167, 168, 169]);
  assert.deepEqual(
    sensors.get(166).map((s) => [s.name, s.enabledByDefault]),
    [
      ['Internal temperature', true],
      ['External temperature', false],
      ['Floor temperature', true],
    ],
  );
});

test('sensors of other thermostats keep the name given by the user', () => {
  const other = zTrm3.map((d) => ({ ...d, modelAlias: 'Other', id: d.id }));
  const { sensors } = findThermostatChannels(other);
  assert.equal(sensors.get(13)[0].name, 'Vegg');
});

test('two thermostats are kept apart', () => {
  const other = zTrm3.map((d) => ({
    ...d,
    id: d.id + 100,
    thing: 17,
    fimp: { ...d.fimp, address: '8' },
  }));
  const { sensors } = findThermostatChannels([...zTrm3, ...other]);
  assert.deepEqual(sensors.get(13).map((s) => s.device.id), [14, 15, 16]);
  assert.deepEqual(sensors.get(113).map((s) => s.device.id), [114, 115, 116]);
});

test('nothing is hidden unless it is shown elsewhere', () => {
  const extra = (d) => ({ ...d, services: { ...d.services, out_bin_switch: svc } });
  assert.deepEqual(merged([room, external, floor]), []);
  assert.deepEqual(merged([extra(root), thermostat]), []);
  assert.deepEqual(merged([thermostat, extra(room)]), []);
  assert.deepEqual(merged([thermostat, { ...thermostat, id: 99 }, room]), []);
  assert.deepEqual(merged([thermostat, { ...room, thing: undefined }]), []);
  assert.deepEqual(merged([root, room]), [14]);
});

test('thermostats of other types are left as they are', () => {
  const services = { thermostat: svc, sensor_temp: svc };
  const zwave = { id: 1, thing: 1, fimp: { adapter: 'zwave-ad', address: '1', group: 'ch_0' }, services };
  const zigbee = { id: 2, thing: 2, fimp: { adapter: 'zigbee', address: '2' }, services };
  const cloud = { id: 3, services };
  const zones = [1, 2, 3].map((n) => ({
    id: 10 + n,
    thing: 4,
    fimp: { adapter: 'zwave-ad', address: '4', group: `ch_${n}` },
    services: { thermostat: svc },
  }));
  const { sensors, mergedIds } = findThermostatChannels([zwave, zigbee, cloud, ...zones]);
  assert.equal(mergedIds.size, 0);
  assert.ok([...sensors.values()].every((s) => s.length === 0));
});
