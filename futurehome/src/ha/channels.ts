import {
  VinculumPd7Device,
  VinculumPd7Service,
} from '../fimp/vinculum_pd7_device';
import { SensorComponent } from './mqtt_components/sensor';

// The hub lists every channel of a multi-channel Z-Wave device as a device of
// its own. A Heatit Z-TRM3 becomes five: the root (a copy of the thermostat),
// the thermostat, and a temperature sensor on each of the other channels.
// ─────────────────────────────────────────────────────────────
// This finds the channels that belong together, so they can be shown as one
// Home Assistant device. Nothing changes on the hub.

/** A service of another channel, shown as part of the main device. */
export type MergedService = {
  device: VinculumPd7Device;
  svcName: string;
  svc: VinculumPd7Service;
  /** Changes to the entities of this service. */
  overrides?: Partial<SensorComponent>;
};

export type MergedChannels = {
  /** Services to show on a device, by the ID of that device. */
  services: Map<number, MergedService[]>;
  /** IDs of the devices that are part of another one, or a copy of it. */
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

/** The name given by the user. Until renamed, it is e.g. "Heatit - Z-TRM3 ch_2". */
function ownName(device: VinculumPd7Device): string | undefined {
  const model = device.modelAlias ?? '';
  const name = device.client?.name?.trim() ?? '';
  return name && !(model && name.startsWith(model)) ? name : undefined;
}

function describeSensor(device: VinculumPd7Device): {
  name: string;
  enabled_by_default: boolean;
} {
  const model = device.modelAlias ?? '';
  const channel = device.fimp?.group ?? '';
  const name = ownName(device);

  const zTrm3Name = model.includes('Z-TRM3') ? zTrm3Sensors[channel] : undefined;
  if (zTrm3Name) {
    return {
      name: zTrm3Name,
      // The external sensor is optional, and reports 0 °C when not connected
      enabled_by_default: channel !== 'ch_3' || !!name,
    };
  }
  return {
    name: name ?? `Temperature ${channel}`,
    enabled_by_default: true,
  };
}

/** Finds the parts of a multi-channel thermostat. */
function mergeThermostat(
  channels: VinculumPd7Device[],
  result: MergedChannels,
): void {
  const thermostats = channels.filter((d) =>
    mainServices(d).includes('thermostat'),
  );
  const root = thermostats.find((d) => d.fimp?.group === 'ch_0');
  const others = thermostats.filter((d) => d !== root);
  // With several real thermostats it is unknown which one a sensor belongs to
  if (others.length > 1) {
    return;
  }
  const thermostat = others[0] ?? root;
  if (!thermostat) {
    return;
  }

  // The root only repeats the first channel, unless it offers more than that
  if (root && root !== thermostat) {
    const known = mainServices(thermostat);
    if (mainServices(root).every((name) => known.includes(name))) {
      result.mergedIds.add(root.id);
    }
  }

  const services: MergedService[] = [];
  for (const device of channels) {
    const names = mainServices(device);
    if (names.length !== 1 || names[0] !== 'sensor_temp') {
      continue;
    }
    services.push({
      device,
      svcName: 'sensor_temp',
      svc: device.services!.sensor_temp,
      overrides: { state_class: 'measurement', ...describeSensor(device) },
    });
    result.mergedIds.add(device.id);
  }
  result.services.set(thermostat.id, services);
}

/** Whether a service offers nothing more than the same one on another channel. */
function repeats(
  svc: VinculumPd7Service,
  other: VinculumPd7Service | undefined,
): boolean {
  const units: string[] = svc.props?.sup_units ?? [];
  const otherUnits: string[] = other?.props?.sup_units ?? [];
  return !!other?.enabled && units.every((unit) => otherUnits.includes(unit));
}

/**
 * Finds the parts of a Fibaro Single Switch 2. It has one output (channel 1).
 * Channel 2 is the S2 input, which is only used for associations with other
 * devices. The root repeats channel 1, and has the alarms and scenes of the
 * whole device.
 * https://support.futurehome.no/hc/en-no/articles/213341186
 *
 * The Double Switch 2 (FGS-223) looks the same, but has an output on each
 * channel. That is why this depends on the model.
 */
function mergeFibaroSingleSwitch(
  channels: VinculumPd7Device[],
  result: MergedChannels,
): void {
  const find = (group: string) =>
    channels.find((d) => d.fimp?.group === group);
  const output = find('ch_1');
  if (
    !output ||
    !output.modelAlias?.includes('FGS-213') ||
    !mainServices(output).includes('out_bin_switch')
  ) {
    return;
  }

  const services: MergedService[] = [];

  const root = find('ch_0');
  if (root) {
    for (const svcName of mainServices(root)) {
      const svc = root.services![svcName];
      if (!repeats(svc, output.services?.[svcName])) {
        services.push({ device: root, svcName, svc });
      }
    }
    result.mergedIds.add(root.id);
  }

  // Leave the input alone if it turns out to offer more than expected
  const input = find('ch_2');
  if (input && mainServices(input).join() === 'out_bin_switch') {
    const name = ownName(input);
    services.push({
      device: input,
      svcName: 'out_bin_switch',
      svc: input.services!.out_bin_switch,
      // Somebody who has named it is probably using it
      overrides: { name: name ?? 'S2 input', enabled_by_default: !!name },
    });
    result.mergedIds.add(input.id);
  }

  result.services.set(output.id, services);
}

export function findMergedChannels(
  devices: VinculumPd7Device[],
): MergedChannels {
  const result: MergedChannels = { services: new Map(), mergedIds: new Set() };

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
    mergeThermostat(channels, result);
    mergeFibaroSingleSwitch(channels, result);
  }

  return result;
}
