'use strict';
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Aedes } = require('aedes');
const mqtt = require('mqtt');

const HUB_ID = 'testhub';
const HUB_PORT = 1884; // not configurable in the add-on
const VINCULUM = 'pt:j1/mt:cmd/rt:app/rn:vinculum/ad:1';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, what, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const result = check();
    if (result) return result;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

async function startBroker(port) {
  const aedes = await Aedes.createBroker();
  const server = net.createServer(aedes.handle);
  const sockets = new Set();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    aedes,
    async stop() {
      const closed = new Promise((resolve) => server.close(resolve));
      sockets.forEach((s) => s.destroy());
      await closed;
      aedes.close();
    },
  };
}

const addr = (service, id) => `/rt:dev/rn:zw/ad:1/sv:${service}/ad:${id}`;

const devices = [
  {
    id: 1,
    client: { name: 'Switch' },
    fimp: { adapter: 'zwave-ad', address: '9' },
    services: {
      out_bin_switch: {
        addr: addr('out_bin_switch', '9_1'),
        enabled: true,
        intf: ['cmd.binary.set', 'evt.binary.report'],
        props: {},
      },
      meter_elec: {
        addr: addr('meter_elec', '9_1'),
        enabled: true,
        intf: ['evt.meter.report'],
        props: { sup_units: ['W', 'kWh', 'power_factor'] },
      },
      scene_ctrl: {
        addr: addr('scene_ctrl', '9_0'),
        enabled: true,
        intf: ['evt.scene.report'],
        props: {},
      },
      sensor_price: {
        addr: addr('sensor_price', '9_0'),
        enabled: true,
        intf: [],
        props: {},
      },
    },
  },
  {
    id: 2,
    client: { name: 'Thermostat' },
    fimp: { adapter: 'zwave-ad', address: '6' },
    services: {
      thermostat: {
        addr: addr('thermostat', '6_1'),
        enabled: true,
        intf: ['cmd.setpoint.set', 'evt.setpoint.report'],
        props: { sup_modes: ['off', 'heat'], sup_setpoints: ['heat'] },
      },
      meter_elec: {
        addr: addr('meter_elec', '6_1'),
        enabled: true,
        intf: ['evt.meter.report'],
        props: { sup_units: ['W', 'kWh'] },
      },
      sensor_temp: {
        addr: addr('sensor_temp', '6_1'),
        enabled: true,
        intf: ['evt.sensor.report'],
        props: {},
      },
    },
  },
];

const interfaces = {
  alarm_heat: ['evt.alarm.report'],
  alarm_power: ['evt.alarm.report'],
  meter_elec: ['cmd.meter.reset', 'evt.meter.report'],
  out_bin_switch: ['cmd.binary.set', 'evt.binary.report'],
  scene_ctrl: ['evt.scene.report'],
};

// The channels of multi-channel devices, with names as a user could have set them
const channel = (id, group, name, services, node = {}) => ({
  id,
  client: { name },
  thing: 12,
  modelAlias: 'Heatit - Z-TRM3',
  fimp: { adapter: 'zwave-ad', address: '7', group },
  ...node,
  services: Object.fromEntries(
    Object.entries({ dev_sys: {}, ...services }).map(([service, props]) => [
      service,
      {
        addr: addr(service, `${node.fimp?.address ?? 7}_${group.slice(3)}`),
        enabled: true,
        intf: interfaces[service] ?? [],
        props,
      },
    ]),
  ),
});
const fibaroChannel = (id, group, name, services) =>
  channel(id, group, name, services, {
    thing: 24,
    modelAlias: 'Fibaro - Single Switch 2 - FGS-213',
    fimp: { adapter: 'zwave-ad', address: '11', group },
  });
const fibaro = [
  fibaroChannel(24, 'ch_0', 'Utelys', {
    out_bin_switch: {},
    meter_elec: { sup_units: [] },
    alarm_heat: { sup_events: ['overheat'] },
    alarm_power: { sup_events: ['over_current'] },
    scene_ctrl: {},
  }),
  fibaroChannel(25, 'ch_1', 'Utelys', {
    out_bin_switch: {},
    meter_elec: { sup_units: ['W', 'power_factor'] },
  }),
  fibaroChannel(26, 'ch_2', 'Fibaro - Single Switch 2 - FGS-213 ch_2', {
    out_bin_switch: {},
  }),
];
const heating = {
  meter_elec: { sup_units: ['W', 'kWh'] },
  thermostat: { sup_modes: ['off', 'heat'], sup_setpoints: ['heat'] },
};
const temperature = { basic: {}, sensor_temp: { sup_units: ['C'] } };
const zTrm3 = [
  channel(12, 'ch_0', 'Heatit - Z-TRM3 Bad', { ...heating, version: {} }),
  channel(13, 'ch_1', 'Varmekabel', heating),
  channel(14, 'ch_2', 'Vegg', temperature),
  channel(15, 'ch_3', 'Heatit - Z-TRM3 ch_3', temperature),
  channel(16, 'ch_4', 'Gulv', {
    ...temperature,
    sensor_temp: { sup_units: ['C'], thing_role: 'main' },
  }),
];
devices.push(...zTrm3, ...fibaro);

const value = (val, extra = {}) => ({ ts: '2026-12-25 12:00:00 +0100', val, ...extra });
/** Values that tests can change */
const hubState = { heatingPower: 880 };
const state = () => [
  {
    id: 1,
    services: [
      {
        name: 'out_bin_switch',
        addr: addr('out_bin_switch', '9_1'),
        attributes: [{ name: 'binary', values: [value(false)] }],
      },
      {
        name: 'meter_elec',
        addr: addr('meter_elec', '9_1'),
        attributes: [{ name: 'meter', values: [value(0, { props: { unit: 'W' } })] }],
      },
    ],
  },
  {
    id: 2,
    services: [
      {
        name: 'thermostat',
        addr: addr('thermostat', '6_1'),
        attributes: [
          { name: 'mode', values: [value('heat')] },
          { name: 'setpoint', values: [value({ type: 'heat', temp: '5', unit: 'C' })] },
        ],
      },
      {
        name: 'sensor_temp',
        addr: addr('sensor_temp', '6_1'),
        attributes: [{ name: 'sensor', values: [value(18.1)] }],
      },
    ],
  },
  {
    id: 13,
    services: [
      {
        name: 'thermostat',
        addr: addr('thermostat', '7_1'),
        attributes: [
          { name: 'mode', values: [value('heat')] },
          { name: 'setpoint', values: [value({ type: 'heat', temp: '25', unit: 'C' })] },
        ],
      },
      {
        name: 'meter_elec',
        addr: addr('meter_elec', '7_1'),
        attributes: [
          { name: 'meter', values: [value(hubState.heatingPower, { props: { unit: 'W' } })] },
        ],
      },
    ],
  },
  ...[
    [24, 0, false],
    [25, 1, false],
    [26, 2, true],
  ].map(([id, ch, val]) => ({
    id,
    services: [
      {
        name: 'out_bin_switch',
        addr: addr('out_bin_switch', `11_${ch}`),
        attributes: [{ name: 'binary', values: [value(val)] }],
      },
    ],
  })),
  ...[
    [14, 2, 16.8],
    [15, 3, 0],
    [16, 4, 25.2],
  ].map(([id, ch, val]) => ({
    id,
    services: [
      {
        name: 'sensor_temp',
        addr: addr('sensor_temp', `7_${ch}`),
        attributes: [{ name: 'sensor', values: [value(val)] }],
      },
    ],
  })),
];

/** A hub that answers what the add-on asks for and records its commands. */
async function startHub() {
  const broker = await startBroker(HUB_PORT);
  const hub = {
    commands: [],
    mode: 'home',
    answering: true,
    modeChange: 'accept', // or 'reject'
    stop: broker.stop,
    /** Send the state without being asked, like when another app asks for it */
    sendState: () =>
      broker.aedes.publish({
        topic: VINCULUM.replace('mt:cmd', 'mt:evt'),
        payload: JSON.stringify({
          type: 'evt.pd7.response',
          serv: 'vinculum',
          val: { param: { state: { devices: state() } } },
        }),
        qos: 1,
      }),
  };
  broker.aedes.on('publish', (packet, client) => {
    if (!client || !packet.topic.startsWith('pt:j1/mt:cmd')) return;
    const msg = JSON.parse(packet.payload.toString());
    const reply = (type, val) =>
      broker.aedes.publish({
        topic: packet.topic.replace('mt:cmd', 'mt:evt'),
        payload: JSON.stringify({ corid: msg.uid, type, serv: msg.serv, val }),
        qos: 1,
      });

    if (packet.topic !== VINCULUM) {
      hub.commands.push({ topic: packet.topic, ...msg });
      return;
    }
    if (!hub.answering) return;
    if (msg.val.cmd === 'set') {
      hub.commands.push({ topic: packet.topic, ...msg });
      if (hub.modeChange === 'reject') return reply('evt.error.report', 'no');
      hub.mode = msg.val.id;
      return reply('evt.pd7.response', { success: true });
    }
    const param = {
      house: { house: { hubId: HUB_ID, mode: hub.mode } },
      mode: { mode: ['home', 'away', 'sleep', 'vacation'].map((id) => ({ id })) },
      device: { device: devices },
      state: { state: { devices: state() } },
    }[msg.val.param.components[0]];
    reply('evt.pd7.response', { success: true, param });
  });
  return hub;
}

/** Home Assistant's broker, recording the values that would be shown. */
async function startHomeAssistant() {
  const broker = await startBroker(0);
  const client = await mqtt.connectAsync(`mqtt://127.0.0.1:${broker.port}`);
  const topics = {};
  const history = [];
  client.on('message', (topic, payload) => {
    topics[topic] = payload.toString();
    history.push([topic, payload.toString()]);
  });
  await client.subscribeAsync('#');
  return {
    port: broker.port,
    topics,
    history,
    publish: (topic, payload, options) =>
      client.publishAsync(topic, payload, { qos: 1, ...options }),
    async stop() {
      await client.endAsync(true);
      await broker.stop();
    },
  };
}

function startAddon(ha) {
  const child = spawn(process.execPath, [path.join(__dirname, '../dist/index.js')], {
    env: {
      ...process.env,
      FH_HUB_IP: '127.0.0.1',
      FH_USERNAME: 'test',
      FH_PASSWORD: 'test',
      TP_ALLOW_EMPTY: 'true',
      MQTT_HOST: '127.0.0.1',
      MQTT_PORT: String(ha.port),
    },
  });
  const addon = { log: '', exited: false };
  child.stdout.on('data', (d) => (addon.log += d));
  child.stderr.on('data', (d) => (addon.log += d));
  const exit = new Promise((resolve) =>
    child.on('exit', () => {
      addon.exited = true;
      resolve();
    }),
  );
  addon.kill = async () => {
    child.kill('SIGKILL');
    await exit;
  };
  return addon;
}

module.exports = { fibaro, hubState, HUB_ID, zTrm3, addr, sleep, waitFor, startHub, startHomeAssistant, startAddon };
