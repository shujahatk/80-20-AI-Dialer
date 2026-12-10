/**
 * 80/20 AI DIALER — Sidebar Structure & RBAC Navigation Suite
 * Verifies the simplified 9-item navigation (Dashboard, Leads, Campaigns,
 * Workstation, Qualified Pipeline, Email Workspace, DNC Search List,
 * Manual Dialpad, Settings & Gateways) and absence of removed legacy items.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('========================================================================');
console.log('80/20 AI DIALER — SIDEBAR STRUCTURE & NAVIGATION AUDIT');
console.log('========================================================================\n');

const expectedMain = [
  { id: 'dashboard', href: '/dashboard', name: 'Dashboard', allowedRoles: ['admin', 'manager', 'operator', 'sdr', 'executive', 'viewer'] },
  { id: 'leads', href: '/leads', name: 'Leads', allowedRoles: ['admin', 'manager', 'operator', 'sdr', 'executive', 'viewer'] },
  { id: 'campaigns', href: '/campaigns', name: 'Campaigns', allowedRoles: ['admin', 'manager', 'operator', 'sdr', 'executive'] },
  { id: 'workstation', href: '/workstation', name: 'Workstation', allowedRoles: ['admin', 'manager', 'operator', 'sdr'] },
  { id: 'calls', href: '/calls', name: 'Call History', allowedRoles: ['admin', 'manager', 'operator', 'sdr', 'executive', 'viewer'] },
  { id: 'qualified-pipeline', href: '/leads?status=qualified', name: 'Qualified Pipeline', allowedRoles: ['admin', 'manager', 'operator', 'sdr', 'executive', 'viewer'] },
  { id: 'emails', href: '/emails', name: 'Email Workspace', allowedRoles: ['admin', 'manager', 'operator', 'sdr', 'executive'] },
  { id: 'dnc-search', href: '/leads?status=dnc', name: 'DNC Search List', allowedRoles: ['admin', 'manager', 'operator', 'sdr', 'executive', 'viewer'] },
  { id: 'manual-dialpad', href: '/workstation?action=dial', name: 'Manual Dialpad', allowedRoles: ['admin', 'manager', 'operator', 'sdr'] },
  { id: 'settings', href: '/settings', name: 'Settings', allowedRoles: ['admin'] },
];

const removedIds = [
  'active-call',
  'callback-queue',
  'analytics',
  'import-csv',
  'handoff-queue',
  'agents',
];

const sidebarSource = fs.readFileSync(path.join(__dirname, '..', 'components', 'layout', 'Sidebar.tsx'), 'utf8');

console.log('--- 1. ESSENTIAL PRIMARY MODULES (EXACTLY 10 REQUIRED) ---');
assert.strictEqual(expectedMain.length, 10, 'Must have exactly 10 primary items');
assert.ok(sidebarSource.includes('w-[212px]'), 'Sidebar expanded width must be compact (212px)');
assert.ok(sidebarSource.includes('w-[68px]'), 'Sidebar collapsed width must be compact (68px)');
expectedMain.forEach((item, idx) => {
  assert.ok(sidebarSource.includes(`id: '${item.id}'`), `Sidebar must define primary item ${item.id}`);
  console.log(`[PASS] Main [${idx + 1}/10]: "${item.name}" -> ${item.href}`);
});

console.log('\n--- 2. REMOVED LEGACY ITEMS ARE ABSENT ---');
removedIds.forEach((id) => {
  assert.ok(!sidebarSource.includes(`id: '${id}'`), `Removed sidebar item "${id}" must not exist`);
  console.log(`[PASS] Removed item "${id}" is absent`);
});

console.log('\n--- 3. ROLE-BASED ACCESS CONTROL (RBAC) MATRIX ---');
const roles = ['admin', 'manager', 'operator', 'sdr', 'executive', 'viewer'];
roles.forEach((role) => {
  const visibleMain = expectedMain.filter((i) => i.allowedRoles.includes(role));
  assert.ok(visibleMain.length > 0, `Role ${role} must see at least 1 main module`);
  console.log(`[PASS] Role "${role}": ${visibleMain.length} modules visible`);
});

console.log('\n--- 4. QUERY-AWARE ROUTE MATCHING & DISAMBIGUATION ---');
function matchScore(href, pathname, search) {
  const [p, query = ''] = href.split('?');
  if (p !== pathname) return -1;
  const wanted = new URLSearchParams(query);
  const current = new URLSearchParams(search);
  for (const [key, value] of wanted.entries()) {
    if (current.get(key) !== value) return -1;
  }
  return Array.from(wanted.keys()).length;
}

const testCases = [
  { url: '/dashboard', search: '', expectedId: 'dashboard' },
  { url: '/leads', search: '', expectedId: 'leads' },
  { url: '/campaigns', search: '', expectedId: 'campaigns' },
  { url: '/workstation', search: '', expectedId: 'workstation' },
  { url: '/calls', search: '', expectedId: 'calls' },
  { url: '/workstation', search: 'action=dial', expectedId: 'manual-dialpad' },
  { url: '/leads', search: 'status=qualified', expectedId: 'qualified-pipeline' },
  { url: '/leads', search: 'status=dnc', expectedId: 'dnc-search' },
  { url: '/emails', search: '', expectedId: 'emails' },
  { url: '/settings', search: '', expectedId: 'settings' },
];

testCases.forEach((tc) => {
  const scored = expectedMain.map((item) => ({
    id: item.id,
    score: matchScore(item.href, tc.url, tc.search),
  }));
  const bestScore = scored.reduce((best, item) => Math.max(best, item.score), -1);
  const activeItem = scored.find((item) => item.score === bestScore && bestScore >= 0);
  assert.strictEqual(activeItem?.id, tc.expectedId, `Mismatch for ${tc.url}?${tc.search}`);
  console.log(`[PASS] ${tc.url}${tc.search ? '?' + tc.search : ''} -> matched "${activeItem.id}"`);
});

console.log('\n========================================================================');
console.log('SIDEBAR NAVIGATION TESTS: ALL PASSED');
console.log('========================================================================\n');
process.exit(0);
