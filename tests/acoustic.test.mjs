import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { StopWaitARQ } from '../js/arq.js';
import { packSignal, unpackSignal } from '../js/sdp.js';
import { SonicLink } from '../js/sonic.js';

const require = createRequire(import.meta.url);
const buildCodec = require('../js/vendor/ggwave.js');
globalThis.ggwave_factory = () => buildCodec({ print() {}, printErr() {} });
globalThis.document = {
  createElement: () => ({}),
  head: { append: (script) => script.onload() },
};

function fixture(type) {
  const fingerprint = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join(':');
  return packSignal({
    type,
    sdp: [
      'a=ice-ufrag:someUser',
      'a=ice-pwd:SomeVeryLongPasswordForTheIce',
      'a=fingerprint:sha-256 ' + fingerprint,
      'a=setup:' + (type === 'offer' ? 'actpass' : 'active'),
      'a=candidate:10 1 udp 2122260223 ABCDEFG-12345-ABCD-EFG1-ABCDEF012345.local 50644 typ host',
      '',
    ].join('\r\n'),
  });
}

function feedWave(link, wave) {
  const samples = new Float32Array(Math.ceil(wave.length / 4096) * 4096 + 4 * 4096);
  samples.set(wave);
  for (let offset = 0; offset < samples.length; offset += 4096) {
    link.decodeWindow(samples.subarray(offset, offset + 4096));
  }
}

test('compact SDP preserves the session type and rejects truncated payloads', () => {
  const offer = fixture('offer');
  assert.match(unpackSignal(offer, 'offer').sdp, /\.local 50644 typ host/);
  assert.throws(() => unpackSignal(offer, 'answer'), /wrong pairing code type/);
  assert.throws(() => unpackSignal(offer.subarray(0, -1), 'offer'), /Incomplete/);
});

for (const sampleRate of [44_100, 48_000]) {
  test(`full-sized ggwave frames and final ACK retry at ${sampleRate} Hz`, async () => {
    const controller = new AbortController();
    const { signal } = controller;
    const offerer = new SonicLink({ sampleRate }, signal);
    const listener = new SonicLink({ sampleRate }, signal);
    const offer = fixture('offer');
    const answer = fixture('answer');
    let offered = 0;
    let answered = 0;
    let answerDelivery;
    let droppedAck = false;
    const listenerEvents = [];

    try {
      await Promise.all([offerer.init(), listener.init()]);
      offerer.messageId = 235;
      listener.messageId = 120;
      offerer.play = async (wave) => feedWave(listener, wave);
      listener.play = async (wave) => feedWave(offerer, wave);

      const a = new StopWaitARQ({
        send: (frame) => {
          if (frame[0] & 0x80 && !droppedAck) {
            droppedAck = true;
            return Promise.resolve();
          }
          return offerer.send(frame);
        },
        initiator: true,
        signal,
        rtoMs: 5,
        onEvent() {},
      });
      const b = new StopWaitARQ({
        send: (frame) => listener.send(frame),
        initiator: false,
        signal,
        rtoMs: 5,
        onEvent: (message) => listenerEvents.push(message),
      });
      offerer.onMessage = (frame) => a.feed(frame);
      listener.onMessage = (frame) => b.feed(frame);

      a.onData = (payload) => {
        answered += 1;
        assert.deepEqual(payload, answer);
      };
      b.onData = (payload) => {
        offered += 1;
        assert.deepEqual(payload, offer);
        answerDelivery = b.deliver(answer, 'Answer');
      };

      assert.equal(await a.deliver(offer, 'Offer'), true);
      assert.equal(await answerDelivery, true);
      assert.equal(offered, 1);
      assert.equal(answered, 1);
      assert.equal(droppedAck, true);
      assert.ok(listenerEvents.includes('Retrying answer (attempt 2).'));
    } finally {
      controller.abort();
      offerer.close();
      listener.close();
    }
  });
}
