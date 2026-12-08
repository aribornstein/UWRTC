import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PairingSession } from '../js/pairing.js';

function listenerSession() {
  const view = { chatStates: [], statuses: [] };
  const session = new PairingSession(false, {
    chatState: (state) => view.chatStates.push(state),
    status: (state) => view.statuses.push(state),
    log() {},
    stage() {},
    finish() {},
  });
  session.peer = { pc: { connectionState: 'connected', iceConnectionState: 'connected', close() {} } };
  session.ackGrace = 2000;
  return { session, view };
}

function openChannel(label) {
  return { label, readyState: 'open', sent: [], send(data) { this.sent.push(data); } };
}

test('the listener accepts already-open channels and can chat before the automatic ping returns', (t) => {
  const { session, view } = listenerSession();
  t.after(() => session.stop());
  const chat = openChannel('tokens');
  const control = openChannel('control');

  session.trackChannel(chat);
  assert.deepEqual(view.chatStates, ['open']);
  session.sendChat('Hello from the listener');
  assert.deepEqual(chat.sent, ['Hello from the listener']);

  session.trackChannel(control);
  control.onopen();
  chat.onopen();
  assert.deepEqual(control.sent, ['ping:0']);
  control.onmessage({ data: 'pong:0' });
  assert.equal(view.statuses.at(-1), 'pass');
});

test('missing ping replies are retried and do not close a usable chat', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { session, view } = listenerSession();
  t.after(() => session.stop());
  const control = openChannel('control');
  const chat = openChannel('tokens');

  session.trackChannel(control);
  session.trackChannel(chat);
  t.mock.timers.tick(750);
  assert.deepEqual(control.sent, ['ping:0', 'ping:1']);
  t.mock.timers.tick(4250);

  assert.equal(view.statuses.at(-1), 'connected');
  assert.equal(session.session.signal.aborted, false);
  session.sendChat('Chat still works');
  assert.deepEqual(chat.sent, ['Chat still works']);
  const sentCount = control.sent.length;
  t.mock.timers.tick(750);
  assert.equal(control.sent.length, sentCount, 'probe retries stop after timeout');
});
