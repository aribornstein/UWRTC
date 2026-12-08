import { PairingSession } from './pairing.js';

const byId = (id) => document.getElementById(id);
const listen = byId('listen');
const start = byId('start');
const stop = byId('stop');
const copy = byId('copy');
const log = byId('log');
const empty = byId('empty');
const copyFeedback = byId('copy-feedback');
const logExport = byId('log-export');
const stages = new Map(Array.from(document.querySelectorAll('[data-stage]'), (item) => [item.dataset.stage, item]));
const labels = { pending: 'Waiting', active: 'In progress', done: 'Complete', failed: 'Failed' };
let session;
let started = 0;
let messages = [];
let lastRoleButton;

function setStatus(state, title, detail) {
  byId('status').dataset.state = state;
  byId('status-title').textContent = title;
  byId('status-detail').textContent = detail;
}

function setStage(name, state) {
  const item = stages.get(name);
  if (state === 'active' && item.dataset.state === 'done') return;
  item.dataset.state = state;
  item.querySelector('.stage-state').textContent = labels[state];
}

function writeLog(message, level) {
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  messages.push(`+${seconds}s  ${message}`);
  const item = document.createElement('li');
  const time = document.createElement('time');
  time.dateTime = `PT${seconds}S`;
  time.textContent = `+${seconds}s`;
  const text = document.createElement('span');
  text.textContent = message;
  if (level) text.dataset.level = level;
  item.append(time, text);

  const atBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
  empty.hidden = true;
  log.hidden = false;
  log.append(item);
  if (atBottom) log.scrollTop = log.scrollHeight;
  copy.disabled = false;
}

function finish(failed = false) {
  const restoreFocus = document.activeElement === stop;
  listen.disabled = start.disabled = false;
  stop.hidden = true;
  if (restoreFocus) lastRoleButton.focus({ preventScroll: true });
  if (failed) {
    for (const [name, item] of stages) {
      if (item.dataset.state === 'active') setStage(name, 'failed');
    }
  }
}

function begin(initiator, button) {
  session?.stop();
  lastRoleButton = button;
  started = performance.now();
  messages = [
    'Ultrasound WebRTC Handshake · session log',
    `Started: ${new Date().toISOString()}`,
    `Browser: ${navigator.userAgent}`,
  ];
  log.replaceChildren();
  copyFeedback.textContent = '';
  logExport.hidden = true;
  for (const name of stages.keys()) setStage(name, 'pending');
  listen.disabled = start.disabled = true;
  stop.hidden = false;
  stop.focus({ preventScroll: true });
  session = new PairingSession(initiator, { status: setStatus, stage: setStage, log: writeLog, finish });
  session.start();
}

listen.addEventListener('click', () => begin(false, listen));
start.addEventListener('click', () => begin(true, start));
stop.addEventListener('click', () => {
  session.stop();
  writeLog('Test stopped.');
  setStatus('idle', 'Test stopped', 'Choose either role to start a new test.');
  for (const [name, item] of stages) {
    if (item.dataset.state === 'active') setStage(name, 'pending');
  }
  finish();
});
copy.addEventListener('click', async () => {
  const report = messages.join('\n');
  try {
    await navigator.clipboard.writeText(report);
    logExport.hidden = true;
    copyFeedback.textContent = 'Session log copied.';
  } catch {
    logExport.value = report;
    logExport.hidden = false;
    logExport.focus();
    logExport.select();
    copyFeedback.textContent = 'Log selected. Use your browser’s copy command.';
  }
});

if (window.isSecureContext && navigator.mediaDevices?.getUserMedia) {
  listen.disabled = start.disabled = false;
  byId('serve-hint').hidden = true;
  byId('pair-hint').hidden = false;
} else {
  setStatus('idle', 'Microphone access unavailable', 'This browser needs a secure page to request the microphone.');
}
window.addEventListener('pagehide', () => {
  session?.stop();
  if (!stop.hidden) {
    setStatus('idle', 'Test ended', 'Choose either role to start a new test.');
    for (const name of stages.keys()) setStage(name, 'pending');
    finish();
  }
});
