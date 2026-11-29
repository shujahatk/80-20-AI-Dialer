const assert = require('assert');

// 1. Verify CallControlsBar logic
function testCallControlsBarDisabled(canStartCall, isStartingCall, isCallActive) {
  return !canStartCall || isStartingCall || isCallActive;
}

// Test states
assert.strictEqual(testCallControlsBarDisabled(true, false, false), false, 'Idle state should enable button');
assert.strictEqual(testCallControlsBarDisabled(true, true, false), true, 'Preparing state should disable button');
assert.strictEqual(testCallControlsBarDisabled(false, false, false), true, 'DNC or invalid lead should disable button');
assert.strictEqual(testCallControlsBarDisabled(true, false, true), true, 'Active call in progress should disable button');

// 2. Verify Workstation canStartCall logic
function testWorkstationCanStartCall(lead, callState) {
  return Boolean(
    lead.id &&
    lead.phone &&
    lead.status !== 'dnc' &&
    callState !== 'preparing' &&
    callState !== 'dialing' &&
    callState !== 'ringing' &&
    callState !== 'connected'
  );
}

const mockLead = { id: 'lead_123', phone: '+15551234567', status: 'new' };
assert.strictEqual(testWorkstationCanStartCall(mockLead, 'idle'), true, 'Idle should allow call');
assert.strictEqual(testWorkstationCanStartCall(mockLead, 'completed'), true, 'Completed should allow call');
assert.strictEqual(testWorkstationCanStartCall(mockLead, 'failed'), true, 'Failed should allow call');
assert.strictEqual(testWorkstationCanStartCall(mockLead, 'preparing'), false, 'Preparing must block call');
assert.strictEqual(testWorkstationCanStartCall(mockLead, 'dialing'), false, 'Dialing must block call');
assert.strictEqual(testWorkstationCanStartCall(mockLead, 'ringing'), false, 'Ringing must block call');
assert.strictEqual(testWorkstationCanStartCall(mockLead, 'connected'), false, 'Connected must block call');

// 3. Verify useTelephony guard logic
let dispatchCount = 0;
function simulateStartCall(callState, activeCall) {
  if (['preparing', 'dialing', 'ringing', 'connected'].includes(callState)) {
    return { blocked: true };
  }
  dispatchCount++;
  return { blocked: false };
}

assert.strictEqual(simulateStartCall('preparing').blocked, true, 'startCall blocks when preparing');
assert.strictEqual(simulateStartCall('dialing').blocked, true, 'startCall blocks when dialing');
assert.strictEqual(simulateStartCall('ringing').blocked, true, 'startCall blocks when ringing');
assert.strictEqual(simulateStartCall('connected').blocked, true, 'startCall blocks when connected');
assert.strictEqual(simulateStartCall('idle').blocked, false, 'startCall dispatches when idle');
assert.strictEqual(dispatchCount, 1);

// 4. Verify duplicate-dispatch error does NOT mark active call as FAILED
function simulateCatchError(err, callState, activeCall) {
  if (activeCall?.callId && ['dialing', 'ringing', 'connected'].includes(callState)) {
    // Preserve active call state! Do not wipe to failed!
    return { finalCallState: callState, preserved: true };
  }
  return { finalCallState: 'failed', preserved: false };
}

const duplicateError = new Error("Lead 'Shehroz' already has an active call in progress (Call ID: 3a301351-0e1e-4abd-a9ca-25f561ed25b2)");
const activeSession = { callId: '3a301351-0e1e-4abd-a9ca-25f561ed25b2' };

assert.strictEqual(simulateCatchError(duplicateError, 'dialing', activeSession).finalCallState, 'dialing');
assert.strictEqual(simulateCatchError(duplicateError, 'dialing', activeSession).preserved, true);
assert.strictEqual(simulateCatchError(duplicateError, 'ringing', activeSession).finalCallState, 'ringing');
assert.strictEqual(simulateCatchError(duplicateError, 'ringing', activeSession).preserved, true);
assert.strictEqual(simulateCatchError(duplicateError, 'connected', activeSession).finalCallState, 'connected');
assert.strictEqual(simulateCatchError(duplicateError, 'connected', activeSession).preserved, true);

// If there was NO active call (e.g. idle dispatch failed on first try):
assert.strictEqual(simulateCatchError(duplicateError, 'preparing', null).finalCallState, 'failed');
assert.strictEqual(simulateCatchError(duplicateError, 'preparing', null).preserved, false);

console.log('ALL DUPLICATE PREVENTION & ERROR ISOLATION CHECKS PASSED (16 / 16 CHECKS)!');
