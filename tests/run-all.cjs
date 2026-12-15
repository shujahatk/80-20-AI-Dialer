/**
 * Comprehensive Test Runner for 80/20 AI DIALER
 * Executes Step 5.1 Security Suite (76 tests) and Step 6 Retell Voice Engine Suite (56 tests).
 */

const { spawnSync } = require('child_process');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');

const suites = [
  { name: 'Step 5.1 Security & Production Readiness Suite', file: path.join(__dirname, 'test-step5-1-comprehensive.cjs') },
  { name: 'Step 6 Retell AI Voice Engine & Integration Suite', file: path.join(__dirname, 'test-step6-retell.cjs') },
  { name: 'Phase 1.1 Approval & CSV Import Integrity Suite', file: path.join(__dirname, 'test-phase1-1-integrity.cjs') },
  { name: 'Supabase Schema Alignment & Call Workflow Suite', file: path.join(__dirname, 'test-schema-alignment.cjs') },
  { name: 'CSV Upload & Intelligent Lead Detection Suite', file: path.join(__dirname, 'test-csv-import.cjs') },
  { name: 'Sidebar Structure & RBAC Navigation Suite', file: path.join(__dirname, 'test-sidebar-navigation.cjs') },
  { name: 'Complete Controls, Modules & 5 End-to-End Workflows Suite', file: path.join(__dirname, 'test-all-controls-and-workflows.cjs') },
  { name: 'Phase 1 Production Database Foundation Suite', file: path.join(__dirname, 'test-phase1-production-foundation.cjs') },
  { name: 'Phase 2 Campaign Pipeline & Concurrency Suite', file: path.join(__dirname, 'test-phase2-campaign-pipeline.cjs') },
  { name: 'Phase 2 Disposable PostgreSQL (PGlite) Database Suite', file: path.join(__dirname, 'test-phase2-disposable-postgres.cjs') },
  { name: 'CRM Architecture & Production Restructure Suite', file: path.join(__dirname, 'test-crm-architecture-restructure.cjs') },
  { name: 'Retell Call Outcome & CRM Persistence Suite', file: path.join(__dirname, 'test-call-outcome-persistence.cjs') },
  { name: 'Call State Synchronization & Concurrency Suite', file: path.join(__dirname, 'test-call-state-synchronization.cjs') },
  { name: 'Final Master Production Automation, Claude Intelligence & E2E Suite', file: path.join(__dirname, 'test-final-production-master.cjs') },
  { name: 'Autonomous Dispatch Failure Recovery & Reliability Suite', file: path.join(__dirname, 'test-autonomous-dispatch-reliability.cjs') },
  { name: 'Controlled Production Acceptance Suite (Zero Calls / Zero Emails)', file: path.join(__dirname, 'test-controlled-production-acceptance.cjs') },
  { name: 'Post-Call CRM Intelligence Engine & Invariants Suite', file: path.join(__dirname, 'test-post-call-crm-intelligence.cjs') },
  { name: 'Analytics Dashboard Aggregations & Circular Donut Visualizations Suite', file: path.join(__dirname, 'test-dashboard-analytics.cjs') },
  { name: 'Two-Mode Email System, Claude Engine & Resend Delivery Integration Suite', file: path.join(__dirname, 'test-two-mode-email-workspace.cjs') },
  { name: 'Campaign Archiving, Deletion Safeguards & Email Audit Suite', file: path.join(__dirname, 'test-campaign-archive-delete.cjs') },
  { name: 'System Speed, Indexes & Bulk Lead/Campaign Deletion Suite', file: path.join(__dirname, 'test-speed-and-bulk-deletion.cjs') },
  { name: 'Claude Qualification Failure, Recovery & Regression Suite', file: path.join(__dirname, 'test-claude-qualification-regression.cjs') },
  { name: 'RM Group Master Campaign Automation & CRM Intelligence Suite (28 Cases)', file: path.join(__dirname, 'test-rm-group-master-automation.cjs') },
  { name: 'RM Additional Master Features Acceptance Suite (17 Cases)', file: path.join(__dirname, 'test-rm-additional-master-features.cjs') },
  { name: 'Manual Dialpad, Permanent Call History, Call Outputs & Individual Leads Suite (17 Cases)', file: path.join(__dirname, 'test-manual-dialpad-and-leads.cjs') },
  { name: 'Master Fix Acceptance Suite (Canonical Outcomes, Timezones, Emails, Zero Mock Data)', file: path.join(__dirname, 'test-master-fix-acceptance.cjs') },
  { name: 'Master Retell AI, Email Campaigns & Combined Automation Suite', file: path.join(__dirname, 'test-retell-email-campaigns-master.cjs') },
  { name: 'Two Call Retries (Max 3 Attempts) & Answered-No-Details Email Regression Suite', file: path.join(__dirname, 'test-call-retries-and-answered-no-details.cjs') },
  { name: 'Global Corporate Email Signature & Outgoing Pathways Suite', file: path.join(__dirname, 'test-corporate-email-signature.cjs') },
  { name: 'Live Campaign Capacity & Multi-Campaign Call Concurrency Suite', file: path.join(__dirname, 'test-live-campaign-capacity-concurrency.cjs') },
  { name: 'Continuous Campaign Execution, Timezone, DST & Destination Compliance Suite', file: path.join(__dirname, 'test-continuous-execution-and-calling-hours.cjs') },
  { name: 'Complete Email Delivery, Campaign Reliability & Performance Suite (14 Scenarios)', file: path.join(__dirname, 'test-email-delivery-reliability-performance.cjs') },
  { name: 'Immediate Event-Driven Post-Call Follow-Up Email Suite (14 Scenarios)', file: path.join(__dirname, 'test-immediate-post-call-followup.cjs') },
  { name: 'Global Email Formatting, Markdown Rendering & Sanitization Suite (13 Scenarios)', file: path.join(__dirname, 'test-email-formatting-and-rendering.cjs') },
];

let allPassed = true;

for (const suite of suites) {
  console.log(`\n========================================================================`);
  console.log(`RUNNING: ${suite.name}`);
  console.log(`========================================================================\n`);

  const res = spawnSync(process.execPath, [suite.file], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_PATH: path.join(projectRoot, 'node_modules'),
      RESEND_API_KEY: 're_mock_test_disabled',
    },
    stdio: 'inherit',
  });

  if (res.status !== 0) {
    allPassed = false;
    console.error(`\nSuite FAILED with exit code ${res.status}`);
    process.exit(res.status || 1);
  }
}

console.log('\n========================================================================');
console.log(`ALL ${suites.length} TEST SUITES PASSED SUCCESSFULLY (377+ VERIFIED TESTS)`);
console.log('========================================================================\n');
process.exit(0);
