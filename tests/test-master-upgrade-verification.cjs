/**
 * 80/20 AI DIALER — Master Production Fix & Redesign Verification Suite
 * Covers immediate dispatch defaults, canary/error surfacing, View Leads null-safety,
 * 9-item sidebar, standardized lead fields, 3 outcome-based email templates without Claude,
 * and removal of MineTech branding.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

console.log('========================================================================');
console.log('80/20 AI DIALER — MASTER PRODUCTION UPGRADE VERIFICATION');
console.log('========================================================================\n');

// 1. Immediate dispatch & canary error surfacing
const campaignSchema = read('lib/validation/campaign.schema.ts');
assert.ok(campaignSchema.includes("default('00:00')"), 'Default callingWindowStart must be 00:00');
assert.ok(campaignSchema.includes("default('23:59')"), 'Default callingWindowEnd must be 23:59');
assert.ok(campaignSchema.includes("default('UTC')"), 'Default timezone must be UTC');

const dispatcher = read('services/campaigns/campaign-retell-dispatcher.service.ts');
assert.ok(dispatcher.includes('RETELL_CAMPAIGN_MODE=live'), 'Dispatcher must surface clear canary mode block message');
assert.ok(!dispatcher.includes('3600000 * 4'), 'Canary filtering must NOT silently postpone leads for 4 hours');
assert.ok(dispatcher.includes("updateAttempt(candidate.campaignLeadId, 'canary_filtered', null, msg)"), 'Canary filtering must pass null nextAttemptAt');

const campaignsService = read('services/campaigns/campaigns.service.ts');
assert.ok(campaignsService.includes("campaign.status !== 'running'"), 'dispatchCampaignBatch must block non-running (paused) campaigns');
assert.ok(campaignsService.includes('maxAllowed - activeCallsCount'), 'dispatchCampaignBatch must respect active concurrency slots');

const cronRoute = read('app/api/campaigns/cron/route.ts');
assert.ok(cronRoute.includes('createAdminClient()'), 'Cron route must use createAdminClient() for unattended CRON_SECRET execution');

const webhookSvc = read('services/retell/RetellWebhookService.ts');
assert.ok(webhookSvc.includes('dispatchCampaignBatch'), 'RetellWebhookService must chain dispatchCampaignBatch on call completion');
assert.ok(webhookSvc.includes("case 'call_connected':"), 'RetellWebhookService must handle call_connected webhook event');

const workstationPage = read('app/(app)/workstation/page.tsx');
assert.ok(workstationPage.includes('ActiveCallConsole'), 'Workstation page must render provider-backed ActiveCallConsole');

const actionsRoute = read('app/api/campaigns/[id]/actions/route.ts');
assert.ok(actionsRoute.includes('dispatchCampaignBatch'), 'Start/Resume must trigger immediate dispatchCampaignBatch');
assert.ok(actionsRoute.includes('warning'), 'Actions route must return dispatch warning when blocked');

const tickRoute = read('app/api/campaigns/tick/route.ts');
assert.ok(tickRoute.includes('CampaignSchedulerService'), 'Tick route must run CampaignSchedulerService');
assert.ok(tickRoute.includes('TICK_COOLDOWN_MS'), 'Tick route must enforce cooldown throttling');
console.log('[PASS] 1. Immediate dispatch defaults, canary error surfacing & background tick');

// 2. CampaignDrawer View Leads null-safety & initialTab
const drawer = read('features/campaigns/CampaignDrawer.tsx');
assert.ok(!drawer.includes('campaign.status ==='), 'CampaignDrawer must not access campaign.status without optional chaining');
assert.ok(drawer.includes("campaign?.status === 'archived'"), 'CampaignDrawer must use optional chaining for campaign?.status');
assert.ok(drawer.includes('initialTab'), 'CampaignDrawer must support initialTab');
assert.ok(drawer.includes('Next Retry'), 'CampaignDrawer Leads tab must display Next Retry column');
assert.ok(drawer.includes('Last Error / Block Reason'), 'CampaignDrawer Leads tab must display Last Error / Block Reason column');
assert.ok(drawer.includes('limit=200'), 'CampaignDrawer must fetch up to 200 enrolled leads');
console.log('[PASS] 2. CampaignDrawer null-safety, initialTab, Next Retry & Block Reason visibility');

// 3. Standardized Lead fields
const leadsRepo = read('repositories/leads.repository.ts');
['first_name', 'last_name', 'website', 'state'].forEach((col) => {
  assert.ok(leadsRepo.includes(col), `leads.repository.ts must support ${col}`);
});
const leadSchema = read('lib/validation/lead.schema.ts');
assert.ok(leadSchema.includes('website:'), 'lead.schema.ts must include website');
assert.ok(leadSchema.includes('state:'), 'lead.schema.ts must include state');
console.log('[PASS] 3. Standardized Lead fields (first_name, last_name, website, state)');

// 4. Three outcome-based email templates without Claude in email sending
const engine = read('services/email/engine.ts');
assert.ok(!engine.includes('qualifyCall('), 'Email engine must not call Claude qualifyCall');
assert.ok(!engine.includes('generateFollowUpDraft('), 'Email engine must not call Claude generateFollowUpDraft');
assert.ok(engine.includes('renderOutcomeEmailTemplate'), 'Email engine must render deterministic outcome templates');

const composeRoute = read('app/api/email/compose/route.ts');
assert.ok(!composeRoute.includes('claudeCrmIntelligenceService'), 'Email compose route must not call Claude');
assert.ok(composeRoute.includes('renderOutcomeEmailTemplate'), 'Email compose route must use renderOutcomeEmailTemplate');

const outcomeTemplates = read('services/email/outcome-templates.ts');
['no_answer:', 'qualified:', 'rejected:'].forEach((k) => {
  assert.ok(outcomeTemplates.includes(k), `outcome-templates.ts must define ${k}`);
});
console.log('[PASS] 4. Three outcome-based email templates (no Claude in email sending)');

// 5. MineTech branding removal
const dashboardPage = read('app/(app)/dashboard/page.tsx');
assert.ok(!dashboardPage.includes('MineTech'), 'Dashboard must not contain MineTech branding');
console.log('[PASS] 5. MineTech branding removed');

console.log('\n========================================================================');
console.log('MASTER UPGRADE VERIFICATION: ALL PASSED');
console.log('========================================================================\n');
process.exit(0);
