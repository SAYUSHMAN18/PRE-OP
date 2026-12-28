const catRoutes = [
  {
    id: 'cat-record',
    title: 'Shift record',
    cue: 'State the shift, beginning hours, operator name and pre-op time before the walkaround.',
    itemIds: ['shift', 'begin-hours', 'preop-by', 'preop-time'],
  },
  {
    id: 'cat-isolation',
    title: 'Isolation and access',
    cue: 'Show the 966 M secured: unit off, wheels chocked, master off, access clear and lockout applied.',
    itemIds: ['unit-off', 'wheels-chocked', 'master-off', 'access-clear', 'locked-out'],
  },
  {
    id: 'cat-workgroup',
    title: '966 M workgroup and exterior',
    cue: 'Walk the complete loader. Name each side while showing the bucket, boom, teeth, running gear, guards, fire system, radiator, fuel cap and cab.',
    itemIds: [
      'damage',
      'tires',
      'bucket',
      'retrieval',
      'leaks',
      'air-intake',
      'fire',
      'guards',
      'fuel-cap',
      'cab',
    ],
  },
  {
    id: 'cat-service',
    title: 'CAT service points',
    cue: 'Read each fluid level and show the visible service area. Inspect the loader grease lines and lubrication points.',
    itemIds: [
      'engine-oil',
      'coolant',
      'hydraulic-oil',
      'transmission-oil',
      'def',
      'fuel',
      'lube-points',
      'grease-system',
    ],
  },
  {
    id: 'cat-cab',
    title: '966 M operator station',
    cue: 'Show the door hardware, seat and belt, visibility, scale, emergency shutdown, fire controls and climate controls.',
    itemIds: [
      'door',
      'seat-belt',
      'visibility',
      'scale',
      'emergency-locks',
      'fire-controls',
      'air-conditioning',
    ],
  },
  {
    id: 'cat-running',
    title: '966 M running checks',
    cue: 'Using the approved procedure, narrate unlock, start, gauges, parking brake, implement and steering controls, alarms, cameras, lights and abnormal sound or smoke.',
    itemIds: [
      'remove-locks',
      'engine-on',
      'lights-on',
      'panel-gauges',
      'brakes',
      'controls',
      'alarms',
      'running-walkaround',
      'warning-lights',
      'other',
      'abnormal',
    ],
  },
  {
    id: 'cat-closeout',
    title: 'CAT shutdown and closeout',
    cue: 'Narrate the timed idle and shutdown, secure the cab, chock the loader, lower work equipment and complete the post-op, event and supervisor record.',
    itemIds: [
      'post-shutdown',
      'post-secure-cab',
      'post-chocks',
      'post-tires',
      'post-leaks',
      'post-bucket',
      'post-attachment',
      'post-lower-equipment',
      'post-scale',
      'post-other',
      'post-cab',
      'safety-events',
      'telematics-events',
      'end-hours',
      'postop-by',
      'postop-time',
      'supervisor-pre-op-name',
      'supervisor-pre-op-comment',
      'supervisor-pre-op-time',
      'supervisor-post-op-name',
      'supervisor-post-op-comment',
      'supervisor-post-op-time',
    ],
  },
];

const komatsuRoutes = [
  {
    id: 'komatsu-record',
    title: 'Shift record',
    cue: 'State the shift, beginning hours, operator name and pre-op time before the walkaround.',
    itemIds: ['shift', 'begin-hours', 'preop-by', 'preop-time'],
  },
  {
    id: 'komatsu-isolation',
    title: 'Isolation and access',
    cue: 'Show the WA500-7 secured: unit off, wheels chocked, master off, access clear and lockout applied.',
    itemIds: ['unit-off', 'wheels-chocked', 'master-off', 'access-clear', 'locked-out'],
  },
  {
    id: 'komatsu-undercarriage',
    title: 'WA500-7 guards and underbody',
    cue: 'Show steps, ladders, platforms and handrails, then the belly pans, fire wrapping, guards and retrieval equipment from useful angles.',
    itemIds: ['access', 'belly-pans', 'fire-wrapping', 'guards', 'retrieval'],
  },
  {
    id: 'komatsu-workgroup',
    title: 'WA500-7 workgroup and exterior',
    cue: 'Walk the complete loader. Name each side while showing the bucket, boom, cutting edge, tires, lugs, leaks, radiator, fire system, fuel cap and cab.',
    itemIds: ['bucket', 'damage', 'tires', 'leaks', 'air-intake', 'fire', 'fuel-cap', 'cab'],
  },
  {
    id: 'komatsu-service',
    title: 'Komatsu service points',
    cue: 'Read each fluid level and show the visible service area. Inspect the WA500 lubrication points and grease-system hoses.',
    itemIds: [
      'engine-oil',
      'coolant',
      'hydraulic-oil',
      'transmission-oil',
      'def',
      'fuel',
      'lube-points',
      'grease-system',
    ],
  },
  {
    id: 'komatsu-cab-running',
    title: 'WA500-7 cab and running checks',
    cue: 'Show the operator station, then narrate start-up, warning panel, brake, implement and steering controls, alarms, cameras, beacon and abnormal sound, vibration or smoke.',
    itemIds: [
      'remove-locks',
      'door',
      'seat-belt',
      'visibility',
      'engine-on',
      'lights-on',
      'panel-gauges',
      'fire-controls',
      'controls',
      'alarms',
      'air-conditioning',
      'running-walkaround',
      'warning-lights',
      'other',
      'brakes',
      'abnormal',
    ],
  },
  {
    id: 'komatsu-closeout',
    title: 'Komatsu shutdown and closeout',
    cue: 'Narrate the timed idle and shutdown, secure the cab, chock the loader, inspect the attachment and record telematics, events and supervisor review.',
    itemIds: [
      'post-shutdown',
      'post-secure-cab',
      'post-chocks',
      'post-tires',
      'post-leaks',
      'post-bucket',
      'post-attachment',
      'post-scale',
      'post-other',
      'post-cab',
      'safety-events',
      'telematics-events',
      'end-hours',
      'postop-by',
      'postop-time',
      'supervisor-pre-op-name',
      'supervisor-pre-op-comment',
      'supervisor-pre-op-time',
      'supervisor-post-op-name',
      'supervisor-post-op-comment',
      'supervisor-post-op-time',
    ],
  },
];

export const FLEET_PROFILES = Object.freeze({
  'cat-966m': Object.freeze({
    id: 'cat-966m',
    manufacturer: 'CATERPILLAR',
    model: '966 M',
    mark: 'CAT',
    theme: 'cat',
    portalTitle: '966 M digital pre-op',
    portalEyebrow: 'CATERPILLAR LOADER · ASSET 100-019370',
    sourceLabel: 'TMS form PREOP-1',
    walkTitle: 'Inspect the 966 M in one continuous pass',
    walkIntro:
      'Start once and keep the camera and microphone running. Name the loader side, component and condition as you move; CAT-specific fields are filled from the narration and timestamped views.',
    timelineHint:
      'A timestamped still is saved every 10 seconds and extra snapshots are unlimited. AI maps each view only to the Caterpillar 966 M form.',
    startLabel: 'Start 966 M inspection',
    reviewLabel: 'Analyze 966 M evidence',
    sectionLabels: {
      'Inspection details': 'CAT record',
      'Safety-Pre': 'CAT isolation',
      Visual: '966 M exterior',
      Fluids: 'CAT fluids',
      Lubrication: 'CAT lubrication',
      'Pre-Op': '966 M controls',
      'Safety-Post': 'CAT shutdown',
      'Post-Op': '966 M post-op',
      'Safety Events': 'Safety events',
      'Telematics Event': 'CAT telematics',
      'Supervisor Report': 'CAT approval',
    },
    routes: catRoutes,
  }),
  'komatsu-wa500': Object.freeze({
    id: 'komatsu-wa500',
    manufacturer: 'KOMATSU',
    model: 'WA500-7',
    mark: 'KOMATSU',
    theme: 'komatsu',
    portalTitle: 'WA500-7 digital pre-op',
    portalEyebrow: 'KOMATSU LOADER · ASSET 100-013702',
    sourceLabel: 'TMS form PREOP-2',
    walkTitle: 'Inspect the WA500-7 in one continuous pass',
    walkIntro:
      'Start once and keep the camera and microphone running. Name the loader side, component and condition as you move; WA500-specific belly pan, fire wrapping and telematics fields are mapped separately.',
    timelineHint:
      'A timestamped still is saved every 10 seconds and extra snapshots are unlimited. AI maps each view only to the Komatsu WA500-7 form.',
    startLabel: 'Start WA500-7 inspection',
    reviewLabel: 'Analyze WA500-7 evidence',
    sectionLabels: {
      'Inspection details': 'Komatsu record',
      'Safety-Pre': 'WA500 isolation',
      Visual: 'WA500 exterior',
      Fluids: 'Komatsu fluids',
      Lubrication: 'Komatsu lubrication',
      'Pre-Op': 'WA500 controls',
      'Safety-Post': 'Komatsu shutdown',
      'Post-Op': 'WA500 post-op',
      'Safety Events': 'Safety events',
      'Telematics Event': 'WA500 telematics',
      'Supervisor Report': 'Komatsu approval',
    },
    routes: komatsuRoutes,
  }),
});

const defaultProfile = (machine) => ({
  id: machine?.id || 'vehicle',
  manufacturer: machine?.manufacturer || machine?.type || 'VEHICLE',
  model: machine?.model || machine?.name || 'Inspection',
  mark:
    machine?.vehicleKind === 'car'
      ? 'CAR'
      : machine?.vehicleKind?.includes('motor')
        ? 'BIKE'
        : 'PREOP',
  theme:
    machine?.vehicleKind === 'car' ? 'car' : machine?.id === 'motorcycle-demo' ? 'bike' : 'default',
  portalTitle: `${machine?.name || 'Vehicle'} inspection`,
  portalEyebrow: `${machine?.type || 'VEHICLE'} · ASSET ${machine?.assetId || machine?.id || ''}`,
  sourceLabel: machine?.sourceDocument || 'Configured checklist',
  walkTitle: `Inspect the ${machine?.vehicleKind || machine?.type || 'vehicle'} in one continuous pass`,
  walkIntro:
    'Start once. Keep the camera and microphone running while you describe each inspected component and its condition.',
  timelineHint:
    'A timestamped still is saved every 10 seconds. Take extra snapshots for important views.',
  startLabel: 'Start continuous inspection',
  reviewLabel: 'Review recording and images with AI',
  sectionLabels: {},
  routes: [],
});

export function machineProfile(machine) {
  return FLEET_PROFILES[machine?.id] || defaultProfile(machine);
}

export function routeCoverage(machine, entries = {}) {
  const profile = machineProfile(machine);
  return profile.routes.map((route) => {
    const rows = route.itemIds.filter((id) => machine.items.some((item) => item.id === id));
    const recorded = rows.filter((id) => {
      const entry = entries[id];
      return Boolean(entry?.claim?.trim() || entry?.photos?.length || entry?.image);
    }).length;
    const confirmed = rows.filter((id) => entries[id]?.confirmed).length;
    return { ...route, total: rows.length, recorded, confirmed };
  });
}

export function validateFleetProfile(machine) {
  const profile = FLEET_PROFILES[machine?.id];
  if (!profile) return { valid: true, missing: [], duplicated: [], unassigned: [] };
  const available = new Set(machine.items.map((item) => item.id));
  const assigned = profile.routes.flatMap((route) => route.itemIds);
  const counts = assigned.reduce((map, id) => map.set(id, (map.get(id) || 0) + 1), new Map());
  return {
    valid:
      assigned.every((id) => available.has(id)) &&
      [...counts.values()].every((count) => count === 1) &&
      machine.items.every((item) => counts.has(item.id)),
    missing: assigned.filter((id) => !available.has(id)),
    duplicated: [...counts].filter(([, count]) => count > 1).map(([id]) => id),
    unassigned: machine.items.filter((item) => !counts.has(item.id)).map((item) => item.id),
  };
}
