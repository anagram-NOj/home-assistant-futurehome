import {
  VinculumPd7Device,
  VinculumPd7Service,
} from '../fimp/vinculum_pd7_device';

// The hub lists every channel of a multi-channel Z-Wave device as a device of
// its own. A Heatit Z-TRM3 becomes five: the root (a copy of the thermostat),
// the thermostat, and a temperature sensor on each of the other channels.
// ─────────────────────────────────────────────────────────────
// This finds the channels that belong together, so they can be shown as one
// Home Assistant device. Nothing changes on the hub.

export type ThermostatSensor = {
  device: VinculumPd7Device;
  svc: VinculumPd7Service;
  name: string;
  enabledByDefault: boolean;
};

export type ThermostatChannels = {
  /** Sensors to show on the thermostat, by the ID of the thermostat. */
  sensors: Map<number, ThermostatSensor[]>;
  /** IDs of the devices that are part of a thermostat, or a copy of it. */
  mergedIds: Set<number>;
};

// Services which don't result in any entity on a sensor channel
const auxiliaryServices = new Set(['basic', 'dev_sys', 'version']);

// Named as in the manual, so that it is clear which sensor each one is
const zTrm3Sensors: Record<string, string> = {
  ch_2: 'Internal temperature',
  ch_3: 'External temperature',
  ch_4: 'Floor temperature',
};

function mainServices(device: VinculumPd7Device): string[] {
  return Object.entries(device.services ?? {})
    .filter(
      ([name, svc]) => svc.addr && svc.enabled && !auxiliaryServices.has(name),
    )
    .map(([name]) => name);
}

function describeSensor(
  device: VinculumPd7Device,
): Pick<ThermostatSensor, 'name' | 'enabledByDefault'> {
  const model = device.modelAlias ?? '';
  const channel = device.fimp?.group ?? '';
  const name = device.client?.name?.trim() ?? '';

  // Until renamed by the user, it is e.g. "Heatit - Z-TRM3 ch_2"
  const hasOwnName = !!name && !(model && name.startsWith(model));

  const zTrm3Name = model.includes('Z-TRM3') ? zTrm3Sensors[channel] : undefined;
  if (zTrm3Name) {
    return {
      name: zTrm3Name,
      // The external sensor is optional, and reports 0 °C when not connected
      enabledByDefault: channel !== 'ch_3' || hasOwnName,
    };
  }
  return {
    name: hasOwnName ? name : `Temperature ${channel}`,
    enabledByDefault: true,
  };
}

export function findThermostatChannels(
  devices: VinculumPd7Device[],
): ThermostatChannels {
  const result: ThermostatChannels = { sensors: new Map(), mergedIds: new Set() };

  const nodes = new Map<string, VinculumPd7Device[]>();
  for (const device of devices) {
    const { adapter, address, group } = device.fimp ?? {};
    if (device.thing == null || !adapter || !address || !group) {
      continue;
    }
    const key = JSON.stringify([device.thing, adapter, address]);
    nodes.set(key, [...(nodes.get(key) ?? []), device]);
  }

  for (const channels of nodes.values()) {
    const thermostats = channels.filter((d) =>
      mainServices(d).includes('thermostat'),
    );
    const root = thermostats.find((d) => d.fimp?.group === 'ch_0');
    const others = thermostats.filter((d) => d !== root);
    // With several real thermostats it is unknown which one a sensor belongs to
    if (others.length > 1) {
      continue;
    }
    const thermostat = others[0] ?? root;
    if (!thermostat) {
      continue;
    }

    // The root only repeats the first channel, unless it offers more than that
    if (root && root !== thermostat) {
      const known = mainServices(thermostat);
      if (mainServices(root).every((name) => known.includes(name))) {
        result.mergedIds.add(root.id);
      }
    }

    const sensors: ThermostatSensor[] = [];
    for (const device of channels) {
      const services = mainServices(device);
      if (services.length !== 1 || services[0] !== 'sensor_temp') {
        continue;
      }
      sensors.push({
        device,
        svc: device.services!.sensor_temp,
        ...describeSensor(device),
      });
      result.mergedIds.add(device.id);
    }
    result.sensors.set(thermostat.id, sensors);
  }

  return result;
}
