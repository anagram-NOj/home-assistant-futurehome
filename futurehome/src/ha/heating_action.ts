import { ha } from './globals';

// Derives whether a thermostat is heating from its power meter, for thermostats
// that measure the load they switch but don't report a state (e.g. Heatit
// Z-TRM3).
// ─────────────────────────────────────────────────────────────
// Low power doesn't always mean idle: with water-based heating, the thermostat
// may only drive a small valve, or nothing at all. "idle" is therefore only used
// once the thermostat has been seen supplying a heating element. That is kept in
// the retained message, so it survives a restart.

/** Above the consumption of the thermostat itself. */
const HEATING_POWER_W = 5;

/** More than a valve uses, less than any heating cable or panel. */
const HEATING_ELEMENT_POWER_W = 50;

export type HeatingAction = 'off' | 'idle' | 'heating' | null;

type HeatingStatus = {
  // `null` is shown as unknown in Home Assistant
  action: HeatingAction;
  heatingElement: boolean;
};

type DevicePayload = Record<string, Record<string, any>>;

const thermostats = new Map<
  string, // state topic of the device
  { topic: string; thermostatAddr: string; meterAddr: string }
>();
const statuses = new Map<string, HeatingStatus>();

export function deriveHeatingStatus(
  mode: unknown,
  power: unknown,
  heatingElementSeen: boolean,
): HeatingStatus {
  const hasPower = typeof power === 'number';
  const heatingElement =
    heatingElementSeen ||
    (mode === 'heat' && hasPower && power >= HEATING_ELEMENT_POWER_W);

  let action: HeatingAction = null;
  if (mode === 'off') {
    action = 'off';
  } else if (mode === 'heat' && hasPower) {
    if (power > HEATING_POWER_W) {
      action = 'heating';
    } else if (heatingElement) {
      action = 'idle';
    }
  }
  return { action, heatingElement };
}

/** Keep the status of a thermostat up to date. Returns the topic it is sent to. */
export function trackHeatingAction(parameters: {
  topicPrefix: string;
  thermostatAddr: string;
  meterAddr: string;
}): string {
  const { topicPrefix, thermostatAddr, meterAddr } = parameters;
  const topic = `${topicPrefix}/heating/state`;
  thermostats.set(`${topicPrefix}/state`, { topic, thermostatAddr, meterAddr });
  return topic;
}

/** Continue with the statuses from before a restart. */
export function restoreHeatingStatuses(
  messages: { topic: string; message: string }[],
): void {
  for (const { topic, message } of messages) {
    if (!topic.endsWith('/heating/state')) {
      continue;
    }
    try {
      const status = JSON.parse(message);
      statuses.set(topic, {
        action: status.action ?? null,
        heatingElement: status.heatingElement === true,
      });
    } catch {
      // Not usable, start over
    }
  }
}

/** Call with every new state of a device. */
export function updateHeatingAction(
  stateTopic: string,
  payload: DevicePayload,
): void {
  const thermostat = thermostats.get(stateTopic);
  if (!thermostat) {
    return;
  }

  const previous = statuses.get(thermostat.topic);
  const status = deriveHeatingStatus(
    payload[thermostat.thermostatAddr]?.mode,
    payload[thermostat.meterAddr]?.meter?.W?.val,
    previous?.heatingElement ?? false,
  );
  if (
    previous?.action === status.action &&
    previous.heatingElement === status.heatingElement
  ) {
    return;
  }
  statuses.set(thermostat.topic, status);
  ha?.publish(thermostat.topic, JSON.stringify(status), {
    retain: true,
    qos: 2,
  });
}
