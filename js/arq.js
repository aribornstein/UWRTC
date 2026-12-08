// Buza's stop-and-wait wire format uses one byte for ACK, role, and sequence.
const ACK = 0x80;
const ROLE = 0x02;
const SEQ = 0x01;

export class StopWaitARQ {
  constructor({ send, initiator, signal, rtoMs, onEvent }) {
    this.send = send;
    this.role = initiator ? 0 : ROLE;
    this.signal = signal;
    this.rtoMs = rtoMs;
    this.onEvent = onEvent;
    this.txSeq = 0;
    this.rxSeq = 0;
    this.txChain = Promise.resolve();
  }

  async deliver(payload, label) {
    const seq = this.txSeq;
    const frame = Uint8Array.of(this.role | seq, ...payload);

    for (let attempt = 0; attempt <= 8; attempt++) {
      this.signal.throwIfAborted();
      this.onEvent(attempt ? `Retrying ${label.toLowerCase()} (attempt ${attempt + 1}).` : `Sending ${label.toLowerCase()} by sound (${payload.length} bytes).`);
      let acknowledge;
      const ack = new Promise((resolve) => { acknowledge = resolve; });
      this.pending = { seq, acknowledge };
      try {
        await this.enqueue(frame);
        // Start waiting after playback. Jitter keeps retries from colliding repeatedly.
        const wait = this.rtoMs * (1 + 0.25 * attempt) * (1 + Math.random() * 0.5);
        if (await this.waitForAck(ack, wait)) {
          this.txSeq ^= 1;
          this.onEvent(`${label} acoustic ACK received.`);
          return true;
        }
      } finally {
        this.pending = null;
      }
    }
    return false;
  }

  waitForAck(ack, ms) {
    this.signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const finish = (callback, value) => {
        clearTimeout(timer);
        this.signal.removeEventListener('abort', onAbort);
        callback(value);
      };
      const onAbort = () => finish(reject, this.signal.reason);
      const timer = setTimeout(() => finish(resolve, false), ms);
      this.signal.addEventListener('abort', onAbort, { once: true });
      ack.then(() => finish(resolve, true));
    });
  }

  feed(frame) {
    if (this.signal.aborted || !frame.length) return;
    const control = frame[0];
    if ((control & ROLE) === this.role || (control & ~(ACK | ROLE | SEQ))) return;
    const seq = control & SEQ;
    if (control & ACK) {
      if (frame.length === 1 && this.pending?.seq === seq) this.pending.acknowledge();
      return;
    }
    if (frame.length === 1) return;

    const ack = this.enqueue(Uint8Array.of(ACK | this.role | seq));
    // Duplicates still get an ACK. Only the expected sequence reaches WebRTC.
    ack.catch(() => {});
    if (seq === this.rxSeq) {
      this.rxSeq ^= 1;
      this.onData(frame.subarray(1), ack);
    }
  }

  enqueue(frame) {
    const sent = this.txChain.then(() => this.send(frame));
    this.txChain = sent.catch(() => {});
    return sent;
  }
}
