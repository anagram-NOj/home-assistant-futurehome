'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findMergedChannels } = require('../dist/ha/channels');
const { zTrm3, fibaro } = require('./helpers');
const demoDevices = require('../dist/mqtt/demo_data/device.json');

const [root, thermostat, room, external, floor] = zTrm3;
const merged = (devices) => [...findMergedChannels(devices).mergedIds].sort();
const svc = { addr: '/x', enabled: true, props: {} };

test('all channels of a Z-TRM3 end up on the thermostat', () => {
  const { services, mergedIds } = findMergedChannels(zTrm3);
  assert.deepEqual([...mergedIds].sort(), [12, 14, 15, 16]);
  assert.deepEqual([...services.keys()], [13]);
});

test('sensors of a Z-TRM3 are named after the channel', () => {
  const { services, mergedIds } = findMergedChannels(demoDevices);
  assert.deepEqual([...mergedIds].sort(), [165, 167, 168, 169]);
  assert.deepEqual(
    services.get(166).map((s) => [s.overrides.name, s.overrides.enabled_by_default]),
    [
      ['Internal temperature', true],
      ['External temperature', false],
      ['Floor temperature', true],
    ],
  );
});

test('sensors of other thermostats keep the name given by the user', () => {
  const other = zTrm3.map((d) => ({ ...d, modelAlias: 'Other', id: d.id }));
  const { services } = findMergedChannels(other);
  assert.equal(services.get(13)[0].overrides.name, 'Vegg');
});

test('two thermostats are kept apart', () => {
  const other = zTrm3.map((d) => ({
    ...d,
    id: d.id + 100,
    thing: 17,
    fimp: { ...d.fimp, address: '8' },
  }));
  const { services } = findMergedChannels([...zTrm3, ...other]);
  assert.deepEqual(services.get(13).map((s) => s.device.id), [14, 15, 16]);
  assert.deepEqual(services.get(113).map((s) => s.device.id), [114, 115, 116]);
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
  const both = { thermostat: svc, sensor_temp: svc };
  const zwave = { id: 1, thing: 1, fimp: { adapter: 'zwave-ad', address: '1', group: 'ch_0' }, services: both };
  const zigbee = { id: 2, thing: 2, fimp: { adapter: 'zigbee', address: '2' }, services: both };
  const cloud = { id: 3, services: both };
  const zones = [1, 2, 3].map((n) => ({
    id: 10 + n,
    thing: 4,
    fimp: { adapter: 'zwave-ad', address: '4', group: `ch_${n}` },
    services: { thermostat: svc },
  }));
  const { services, mergedIds } = findMergedChannels([zwave, zigbee, cloud, ...zones]);
  assert.equal(mergedIds.size, 0);
  assert.ok([...services.values()].every((s) => s.length === 0));
});

test('a Fibaro Single Switch 2 becomes one device', () => {
  const { services, mergedIds } = findMergedChannels(fibaro);
  assert.deepEqual([...mergedIds].sort(), [24, 26]);
  assert.deepEqual(
    services.get(25).map((s) => [s.device.id, s.svcName, s.overrides?.enabled_by_default]),
    [
      [24, 'alarm_heat', undefined],
      [24, 'alarm_power', undefined],
      [24, 'scene_ctrl', undefined],
      [26, 'out_bin_switch', false],
    ],
  );
});

test('a Fibaro Double Switch 2 keeps both outputs', () => {
  const double = fibaro.map((d) => ({ ...d, modelAlias: 'Fibaro - Double Switch 2 - FGS-223' }));
  assert.deepEqual(merged(double), []);
});

test('a Fibaro Single Switch 2 without its output is left alone', () => {
  assert.deepEqual(merged([fibaro[0], fibaro[2]]), []);
});

test('nothing of a Fibaro Single Switch 2 is lost', () => {
  const change = (d, name, services) => ({
    ...d,
    client: { name },
    services: { ...d.services, ...services },
  });
  const [main, output, input] = fibaro;
  const find = (devices, id) => findMergedChannels(devices).services.get(id);

  // A meter with units that the output doesn't have
  const meter = { ...svc, props: { sup_units: ['W', 'kWh'] } };
  const withMeter = change(main, 'Utelys', { meter_elec: meter });
  assert.ok(find([withMeter, output, input], 25).some((s) => s.svcName === 'meter_elec'));

  // An input that is in use, or does more than expected
  const named = find([main, output, change(input, 'Garage')], 25).at(-1);
  assert.deepEqual(named.overrides, { name: 'Garage', enabled_by_default: true });
  const extended = change(input, 'x', { sensor_temp: svc });
  assert.deepEqual(merged([main, output, extended]), [24]);
});

test('several Fibaro switches of the same type are kept apart', () => {
  const other = fibaro.map((d) => ({
    ...d,
    id: d.id + 100,
    thing: 99,
    fimp: { ...d.fimp, address: '12' },
  }));
  const { services } = findMergedChannels([...fibaro, ...other]);
  assert.ok(services.get(25).every((s) => s.device.id < 100));
  assert.ok(services.get(125).every((s) => s.device.id > 100));
});

test('switches of other types are left as they are', () => {
  for (const modelAlias of ['Fibaro - Wall Plug', 'Fibaro - Double Switch 2 - FGS-223', '', undefined]) {
    assert.deepEqual(merged(fibaro.map((d) => ({ ...d, modelAlias }))), []);
  }
});

test('of all sample devices, only the Z-TRM3 is changed', () => {
  const { services, mergedIds } = findMergedChannels(demoDevices);
  assert.equal(mergedIds.size, 4);
  assert.deepEqual(
    [...services].filter(([, merged]) => merged.length).map(([id]) => id),
    [166],
  );
});
