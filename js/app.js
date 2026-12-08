import { CHAT_MESSAGE_LIMIT, PairingSession } from './pairing.js?v=2';

const byId = (id) => document.getElementById(id);
const listen = byId('listen');
const start = byId('start');
const stop = byId('stop');
const copy = byId('copy');
const log = byId('log');
const empty = byId('empty');
const copyFeedback = byId('copy-feedback');
const logExport = byId('log-export');
const chat = byId('chat');
const chatForm = byId('chat-form');
const chatInput = byId('chat-input');
const chatSend = byId('chat-send');
const chatState = byId('chat-state');
const chatMessages = byId('chat-messages');
const chatEmpty = byId('chat-empty');
const chatFeedback = byId('chat-feedback');
const stages = new Map(Array.from(document.querySelectorAll('[data-stage]'), (item) => [item.dataset.stage, item]));
const labels = { pending: 'Waiting', active: 'In progress', done: 'Complete', failed: 'Failed' };
const chatLabels = {
  open: 'Connected',
  interrupted: 'Connection interrupted',
  closed: 'Peer disconnected',
};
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

function setChatState(state) {
  chat.hidden = false;
  chat.dataset.state = state;
  chatState.textContent = chatLabels[state];
  chatInput.disabled = chatSend.disabled = state !== 'open';
  if (state === 'open') {
    chatFeedback.textContent = '';
  }
}

function appendChatMessage(message, fromPeer) {
  const item = document.createElement('li');
  item.dataset.sender = fromPeer ? 'peer' : 'you';
  const sender = document.createElement('strong');
  sender.textContent = fromPeer ? 'Peer' : 'You';
  const text = document.createElement('p');
  text.dir = 'auto';
  text.textContent = message;
  item.append(sender, text);
  chatEmpty.hidden = true;
  chatMessages.append(item);
  const transcript = chatMessages.parentElement;
  transcript.scrollTop = transcript.scrollHeight;
}

function resetChat() {
  chat.hidden = true;
  chatMessages.replaceChildren();
  chatEmpty.hidden = false;
  chatForm.reset();
  chatInput.disabled = chatSend.disabled = true;
  chatFeedback.textContent = '';
}

function resetLog() {
  log.replaceChildren();
  log.hidden = true;
  empty.hidden = false;
  copy.disabled = true;
  copyFeedback.textContent = '';
  logExport.hidden = true;
}

function begin(initiator, button) {
  session?.stop();
  resetChat();
  lastRoleButton = button;
  started = performance.now();
  messages = [
    'Ultrasound WebRTC Handshake · session log',
    `Started: ${new Date().toISOString()}`,
    `Browser: ${navigator.userAgent}`,
  ];
  resetLog();
  for (const name of stages.keys()) setStage(name, 'pending');
  listen.disabled = start.disabled = true;
  stop.hidden = false;
  stop.focus({ preventScroll: true });
  session = new PairingSession(initiator, {
    status: setStatus, stage: setStage, log: writeLog, finish,
    chatState: setChatState,
    chatMessage: (message) => appendChatMessage(message, true),
  });
  session.start();
}

chatInput.maxLength = CHAT_MESSAGE_LIMIT;
chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const message = chatInput.value.trim();
  if (!message) return;
  try {
    session.sendChat(message);
    appendChatMessage(message, false);
    chatInput.value = '';
    chatFeedback.textContent = '';
    chatInput.focus();
  } catch {
    chatFeedback.textContent = 'Message could not be sent. Check the connection and try again.';
  }
});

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

function resetPage() {
  session = undefined;
  messages = [];
  resetChat();
  resetLog();
  stop.hidden = true;
  for (const name of stages.keys()) setStage(name, 'pending');

  const canUseMic = window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);
  listen.disabled = start.disabled = !canUseMic;
  byId('serve-hint').hidden = canUseMic;
  byId('pair-hint').hidden = !canUseMic;
  if (canUseMic) {
    setStatus('idle', 'Ready to pair', 'Choose a role to begin.');
  } else {
    setStatus('idle', 'Microphone access unavailable', 'This browser needs a secure page to request the microphone.');
  }
}

resetPage();
window.addEventListener('pagehide', () => session?.stop());
window.addEventListener('pageshow', (event) => {
  if (event.persisted) resetPage();
});
