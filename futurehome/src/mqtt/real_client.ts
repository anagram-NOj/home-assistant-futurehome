import { connect, MqttClient, OnErrorCallback, OnMessageCallback } from 'mqtt';
import { log } from '../logger';
import { IMqttClient, MqttWill } from './interface';

export class RealMqttClient implements IMqttClient {
  private client: MqttClient;
  private unacknowledged = new Set<number>();

  /**
   * @param behavior.discardUnsentOnClose Never deliver a message after a
   * reconnect. Needed for the hub, where messages are commands: turning on a
   * heater hours after it was requested is worse than not doing it at all.
   */
  constructor(
    private readonly behavior: { discardUnsentOnClose: boolean } = {
      discardUnsentOnClose: false,
    },
  ) {
    this.client = {} as MqttClient; // gets initialized in connect()
  }

  connect(
    url: string,
    options: {
      port: number;
      username: string;
      password: string;
      protocolVersion: 4;
      will?: MqttWill;
    },
  ): void {
    this.client = connect(url, options);

    // MQTT.js keeps messages the broker has not acknowledged and sends them
    // again after reconnecting, no matter how much later that is.
    if (this.behavior.discardUnsentOnClose) {
      this.client.on('close', () => {
        for (const messageId of this.unacknowledged) {
          this.client.removeOutgoingMessage(messageId);
        }
        this.unacknowledged.clear();
      });
    }
  }

  get connected(): boolean {
    return this.client.connected === true;
  }

  subscribe(
    topicObject: string,
    opts?: { qos: 0 | 1 | 2 },
    callback?: (err: Error | null) => void,
  ): void;
  subscribe(topic: string, opts?: any, callback?: any): void {
    if (opts) {
      this.client.subscribe(topic, opts, callback);
    } else {
      this.client.subscribe(topic);
    }
  }

  publish(
    topic: string,
    value: string,
    options: {
      retain?: boolean;
      qos: 0 | 1 | 2;
    },
  ): void {
    if (!this.behavior.discardUnsentOnClose) {
      this.client.publish(topic, value, options);
      return;
    }

    if (!this.connected) {
      log.warn(`Not connected, dropping message to topic "${topic}"`);
      return;
    }
    let messageId: number | undefined;
    this.client.publish(topic, value, options, () => {
      if (messageId !== undefined) {
        this.unacknowledged.delete(messageId);
      }
    });
    if (options.qos > 0) {
      messageId = this.client.getLastMessageId();
      this.unacknowledged.add(messageId);
    }
  }

  on(event: 'message', handler: OnMessageCallback): void;
  on(event: 'error', handler: OnErrorCallback): void;
  on(event: 'connect' | 'close', handler: () => void): void;
  on(event: any, handler: any): void {
    this.client.on(event, handler);
  }

  off(event: 'message', handler: OnMessageCallback): void;
  off(event: 'error', handler: OnErrorCallback): void;
  off(event: any, handler: any): void {
    this.client.off(event, handler);
  }

  removeListener(event: 'message', handler: OnMessageCallback): void {
    this.client.removeListener(event, handler);
  }

  once(event: 'connect', handler: () => void): void;
  once(event: 'error', handler: OnErrorCallback): void;
  once(event: any, handler: any): void {
    this.client.once(event, handler);
  }
}
