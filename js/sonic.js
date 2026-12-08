// Buza's acoustic frame format: base64([message id, sequence, total, ...payload]).
const CODEC_URL = new URL('./vendor/ggwave.js', import.meta.url);
const CHUNK = 90;
const WINDOW = 4096;
const VOLUME = 25;
const FRAME_TTL = 30_000;
export const RX_MARKER_THRESHOLD = 5;

export const PROTOCOL = 'GGWAVE_PROTOCOL_ULTRASOUND_FAST';
export const AUDIO_CONSTRAINTS = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

let factoryPromise;
function loadFactory() {
  if (!factoryPromise) {
    factoryPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = CODEC_URL.href;
      script.onload = () => resolve(globalThis.ggwave_factory);
      script.onerror = () => {
        script.remove();
        reject(new Error('Could not load the bundled sound codec.'));
      };
      document.head.append(script);
    }).catch((error) => {
      factoryPromise = null;
      throw error;
    });
  }
  return factoryPromise;
}

export class SonicLink {
  constructor(context, signal) {
    this.context = context;
    this.signal = signal;
    this.incoming = new Map();
    this.messageId = Math.floor(Math.random() * 256);
  }

  async init() {
    const factory = await loadFactory();
    this.codec = await factory();
    this.signal.throwIfAborted();
    this.codec.disableLog();
    const parameters = this.codec.getDefaultParameters();
    parameters.sampleRateInp = this.context.sampleRate;
    parameters.sampleRateOut = this.context.sampleRate;
    // Keep distinct encoder and decoder instances while sharing one audio route.
    this.encoder = this.codec.init(parameters);
    // At 48 kHz, the default can mistake patterns in long frames for end markers.
    parameters.soundMarkerThreshold = RX_MARKER_THRESHOLD;
    this.decoder = this.codec.init(parameters);
    if (this.encoder < 0 || this.decoder < 0) {
      throw new Error(`The sound codec could not initialize at ${this.context.sampleRate} Hz.`);
    }
  }

  listen(stream, onMessage) {
    this.signal.throwIfAborted();
    this.onMessage = onMessage;
    this.mic = this.context.createMediaStreamSource(stream);
    // The bundled modem consumes blocks of PCM through the existing Buza path.
    this.processor = this.context.createScriptProcessor(WINDOW, 1, 1);
    this.processor.onaudioprocess = ({ inputBuffer }) => this.decodeWindow(inputBuffer.getChannelData(0));
    this.mic.connect(this.processor);
    this.processor.connect(this.context.destination);
  }

  async send(payload) {
    this.signal.throwIfAborted();
    const total = Math.ceil(payload.length / CHUNK);
    const id = this.messageId;
    this.messageId = (id + 1) & 255;
    for (let seq = 0; seq < total; seq++) {
      const part = payload.subarray(seq * CHUNK, (seq + 1) * CHUNK);
      await this.play(this.encode(id, seq, total, part));
    }
  }

  ackAirtimeMs() {
    return this.encode(0, 0, 1, Uint8Array.of(0)).length / this.context.sampleRate * 1000;
  }

  encode(id, seq, total, bytes) {
    const packet = Uint8Array.of(id, seq, total, ...bytes);
    const text = btoa(String.fromCharCode(...packet));
    const wave = this.codec.encode(this.encoder, text, this.codec.ProtocolId[PROTOCOL], VOLUME);
    return new Float32Array(wave.slice().buffer);
  }

  play(wave) {
    this.signal.throwIfAborted();
    const buffer = this.context.createBuffer(1, wave.length, this.context.sampleRate);
    buffer.copyToChannel(wave, 0);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        source.stop();
        cleanup();
        reject(this.signal.reason);
      };
      const cleanup = () => {
        this.signal.removeEventListener('abort', onAbort);
        source.onended = null;
        source.disconnect();
      };
      source.onended = () => { cleanup(); resolve(); };
      this.signal.addEventListener('abort', onAbort, { once: true });
      source.start();
    });
  }

  decodeWindow(samples) {
    const input = new Float32Array(samples);
    const decoded = this.codec.decode(this.decoder, new Int8Array(input.buffer));
    if (!decoded?.length) return;

    let packet;
    try {
      packet = Uint8Array.from(atob(new TextDecoder().decode(decoded)), (char) => char.charCodeAt(0));
    } catch { return; }
    const [id, seq, total] = packet;
    const bytes = packet.subarray(3);
    if (!total || seq >= total || !bytes.length || bytes.length > CHUNK) return;
    if (seq < total - 1 && bytes.length !== CHUNK) return;

    const now = performance.now();
    for (const [otherId, message] of this.incoming) {
      if (now - message.started > FRAME_TTL) this.incoming.delete(otherId);
    }
    let message = this.incoming.get(id);
    if (!message || message.total !== total) {
      message = { started: now, total, parts: new Map() };
      this.incoming.set(id, message);
    }
    message.parts.set(seq, bytes);
    if (message.parts.size !== total) return;

    // ARQ acknowledges duplicate payloads and delivers each sequence only once.
    this.incoming.delete(id);
    const payload = new Uint8Array((total - 1) * CHUNK + message.parts.get(total - 1).length);
    for (const [index, part] of message.parts) payload.set(part, index * CHUNK);
    this.onMessage?.(payload);
  }

  close() {
    if (this.processor) {
      this.processor.onaudioprocess = null;
      this.processor.disconnect();
    }
    this.mic?.disconnect();
    this.incoming.clear();
    if (this.encoder >= 0) this.codec.free(this.encoder);
    if (this.decoder >= 0) this.codec.free(this.decoder);
    this.encoder = this.decoder = null;
  }
}
