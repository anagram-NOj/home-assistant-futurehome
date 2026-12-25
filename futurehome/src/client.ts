import { DemoFimpMqttClient } from './mqtt/demo_client';
import { IMqttClient, MqttWill } from './mqtt/interface';
import { RealMqttClient } from './mqtt/real_client';
import { log } from './logger';

export async function connectHub(opts: {
  hubIp: string;
  username: string;
  password: string;
  demo: boolean;
}): Promise<IMqttClient> {
  const url = `mqtt://${opts.hubIp}`;
  const fimp = await makeClient(
    url,
    1884,
    opts.username,
    opts.password,
    opts.demo,
    { discardUnsentOnClose: true },
  );
  // MQTT.js reconnects by itself.
  fimp.on('close', () => log.warn('No connection to Futurehome Smarthub'));
  fimp.on('connect', () => log.info('Reconnected to Futurehome Smarthub'));

  return fimp;
}

export async function connectHA(opts: {
  mqttHost: string;
  mqttPort: number;
  mqttUsername: string;
  mqttPassword: string;
  will: MqttWill;
}): Promise<{ ha: IMqttClient; retainedMessages: RetainedMessage[] }> {
  const url = `mqtt://${opts.mqttHost}`;
  const ha = await makeClient(
    url,
    opts.mqttPort,
    opts.mqttUsername,
    opts.mqttPassword,
    false,
    { will: opts.will },
  );
  ha.on('close', () =>
    log.warn("No connection to Home Assistant's MQTT broker"),
  );
  ha.on('connect', () =>
    log.info("Reconnected to Home Assistant's MQTT broker"),
  );

  const retainedMessages = await waitForHARetainedMessages(ha);

  return { ha, retainedMessages };
}

type ClientOptions = { discardUnsentOnClose?: boolean; will?: MqttWill };

function makeClient(
  url: string,
  port: number,
  username: string,
  password: string,
  demo: boolean,
  { discardUnsentOnClose = false, will }: ClientOptions = {},
): Promise<IMqttClient> {
  return new Promise((resolve, reject) => {
    const client = demo
      ? new DemoFimpMqttClient()
      : new RealMqttClient({ discardUnsentOnClose });
    client.connect(url, {
      port,
      username,
      password,
      protocolVersion: 4,
      ...(will ? { will } : {}),
    });
    client.once('connect', () => resolve(client));
    client.once('error', reject);
    // Without a listener, a connection error after startup ends the process.
    client.on('error', (e) => log.warn(`MQTT error (${url}): ${e.message}`));
  });
}

export type RetainedMessage = { topic: string; message: string };

async function waitForHARetainedMessages(
  client: IMqttClient,
  timeoutMs = 3000,
): Promise<RetainedMessage[]> {
  const topicPattern = /^homeassistant\/device\/futurehome.*$/;

  return new Promise((resolve, reject) => {
    const retainedMessages: RetainedMessage[] = [];

    const messageHandler = (
      topic: string,
      message: Buffer,
      packet: { retain?: boolean },
    ) => {
      if (packet.retain && topicPattern.test(topic)) {
        retainedMessages.push({ topic, message: message.toString() });
      }
    };

    const errorHandler = (err: Error) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      client.off('message', messageHandler);
      client.off('error', errorHandler);
    };

    client.on('message', messageHandler);
    client.on('error', errorHandler);

    client.subscribe('#', { qos: 1 }, (err) => {
      if (err) {
        cleanup();
        reject(err);
      }
    });

    setTimeout(() => {
      cleanup();
      resolve(retainedMessages);
    }, timeoutMs);
  });
}
