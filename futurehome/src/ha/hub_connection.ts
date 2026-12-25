import { log } from '../logger';

/** How long the hub may be silent before its devices become unavailable. */
export const HUB_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Topic telling Home Assistant whether the values from the hub are current.
 *
 * It is also the last will of the Home Assistant connection, so it has to be
 * known before the hub has been contacted. That is why it is based on the
 * configured hub address and not on the hub ID.
 */
export function hubConnectionTopic(hubIp: string): string {
  return `futurehome/${hubIp.replace(/[^a-zA-Z0-9_-]/g, '_')}/connection`;
}

/**
 * Keeps track of whether the hub answers.
 *
 * The state request sent every 30 seconds is used as the heartbeat, since an
 * open MQTT connection doesn't prove that the hub is able to answer.
 */
export class HubConnection {
  private online: boolean | undefined = undefined;
  private lastStateAt: number;

  constructor(
    private readonly publish: (status: 'online' | 'offline') => void,
    private readonly now: () => number = Date.now,
  ) {
    this.lastStateAt = now();
  }

  /** Call when the hub has answered a state request. */
  stateReceived(): void {
    this.lastStateAt = this.now();
    this.set(true);
  }

  /** Call regularly to notice that the hub has stopped answering. */
  check(): void {
    if (this.now() - this.lastStateAt >= HUB_TIMEOUT_MS) {
      this.set(false);
    }
  }

  /** Publish again, e.g. after the broker has published the last will. */
  republish(): void {
    if (this.online !== undefined) {
      this.publish(this.online ? 'online' : 'offline');
    }
  }

  private set(online: boolean): void {
    if (this.online === online) {
      return;
    }
    if (!online) {
      log.warn('The hub is not answering, marking its devices as unavailable');
    } else if (this.online === false) {
      log.info('The hub is answering again');
    }
    this.online = online;
    this.republish();
  }
}
