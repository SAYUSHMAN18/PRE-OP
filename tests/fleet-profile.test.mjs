import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FLEET_PROFILES,
  machineProfile,
  routeCoverage,
  validateFleetProfile,
} from '../public/fleet-profile.js';

const definition = JSON.parse(readFileSync(new URL('../checklists.json', import.meta.url), 'utf8'));
const machine = (id) => definition.machines.find((row) => row.id === id);

test('Caterpillar and Komatsu each have a complete exact machine profile', () => {
  for (const id of ['cat-966m', 'komatsu-wa500']) {
    const result = validateFleetProfile(machine(id));
    assert.deepEqual(result, { valid: true, missing: [], duplicated: [], unassigned: [] });
    assert.equal(machine(id).captureMode, 'continuous');
    assert.ok(machine(id).inspectionProfile);
    assert.equal(FLEET_PROFILES[id].routes.length, 7);
  }
});

test('The fleet portals are intentionally different, including their unique form fields', () => {
  const cat = machine('cat-966m'),
    komatsu = machine('komatsu-wa500'),
    catProfile = machineProfile(cat),
    komatsuProfile = machineProfile(komatsu);
  assert.equal(catProfile.theme, 'cat');
  assert.equal(komatsuProfile.theme, 'komatsu');
  assert.notEqual(catProfile.walkTitle, komatsuProfile.walkTitle);
  assert.match(
    catProfile.routes
      .map((route) => route.itemIds)
      .flat()
      .join(' '),
    /scale/,
  );
  assert.doesNotMatch(
    catProfile.routes
      .map((route) => route.itemIds)
      .flat()
      .join(' '),
    /belly-pans/,
  );
  assert.match(
    komatsuProfile.routes
      .map((route) => route.itemIds)
      .flat()
      .join(' '),
    /belly-pans/,
  );
  assert.match(
    komatsuProfile.routes
      .map((route) => route.itemIds)
      .flat()
      .join(' '),
    /fire-wrapping/,
  );
});

test('Machine coverage is calculated only from that machine exact item identifiers', () => {
  const cat = machine('cat-966m');
  const coverage = routeCoverage(cat, {
    scale: { claim: 'Scale reads zero.' },
    brakes: { claim: 'Parking brake holds.', confirmed: true },
  });
  const cab = coverage.find((route) => route.id === 'cat-cab');
  const running = coverage.find((route) => route.id === 'cat-running');
  assert.equal(cab.recorded, 1);
  assert.equal(running.recorded, 1);
  assert.equal(running.confirmed, 1);
});
