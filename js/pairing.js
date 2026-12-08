import { StopWaitARQ } from './arq.js';
import { CHANNEL_NAMES, RTCPeer } from './rtc.js';
import { summarizeCandidates } from './sdp.js';
import { AUDIO_CONSTRAINTS, RX_MARKER_THRESHOLD, SonicLink } from './sonic.js';

const AUDIO_TIMEOUT = 30_000;
const ATTEMPT_TIMEOUT = 150_000;
const CONNECTION_TIMEOUT = 20_000;
const PING_TIMEOUT = 5_000;
const PING_RETRY_INTERVAL = 750;
export const CHAT_MESSAGE_LIMIT = 500;

export class PairingSession {
  constructor(initiator, view) {
    this.initiator = initiator;
    this.view = view;
    this.session = new AbortController();
    this.audio = new AbortController();
    this.channels = new Map();
    this.started = performance.now();
  }

  async start() {
    this.view.stage('audio', 'active');
    this.view.status('running', 'Preparing audio', 'Allow microphone access when your browser asks.');
    this.view.log(this.initiator ? 'Role: offerer.' : 'Role: listener.');
    const Audio = window.AudioContext || window.webkitAudioContext;

    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error('Open the page over HTTPS on both devices, or use localhost on this device.');
      }
      if (!Audio || !window.RTCPeerConnection) {
        throw new Error('This browser needs Web Audio and WebRTC data channel support.');
      }

      // Invoke both browser APIs during the button gesture, before loading WASM.
      this.arm(AUDIO_TIMEOUT, () => this.fail('Audio setup timed out', 'Allow microphone access and make sure the tab can play sound.'));
      this.context = new Audio();
      const resume = this.context.resume();
      const mic = navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS }).then((stream) => {
        if (this.audio.signal.aborted) {
          stream.getTracks().forEach((track) => track.stop());
          this.audio.signal.throwIfAborted();
        }
        this.stream = stream;
      });
      this.link = new SonicLink(this.context, this.audio.signal);
      await Promise.all([resume, mic, this.link.init()]);
      this.audio.signal.throwIfAborted();
      this.view.stage('audio', 'done');
      this.view.log(`Microphone ready · ${this.context.sampleRate.toLocaleString()} Hz audio context · ggwave marker threshold ${RX_MARKER_THRESHOLD}.`);

      this.peer = new RTCPeer(this.initiator, this.session.signal, (channel) => this.trackChannel(channel));
      this.watchConnection();
      const airtime = this.link.ackAirtimeMs();
      this.ackGrace = airtime + 2000;
      const arq = new StopWaitARQ({
        send: (bytes) => this.link.send(bytes),
        initiator: this.initiator,
        signal: this.audio.signal,
        rtoMs: airtime + 2500,
        onEvent: (message) => this.view.log(message),
      });
      arq.onData = (payload, ack) => {
        this.receive(arq, payload, ack).catch((error) => this.handleError(error));
      };
      this.link.listen(this.stream, (frame) => arq.feed(frame));
      this.arm(ATTEMPT_TIMEOUT, () => this.fail('Pairing timed out', 'Check the last completed stage. Bring the devices closer and try again.'));

      this.view.stage('offer', 'active');
      if (!this.initiator) {
        this.view.status('running', 'Listening for an offer', 'Tap Start pairing on the other device.');
        return;
      }

      this.view.status('running', 'Sending the offer', 'Keep both devices close while they exchange codes.');
      const offer = await this.peer.offer();
      this.session.signal.throwIfAborted();
      this.view.log(`Offer ICE candidates: ${summarizeCandidates(offer)}.`);
      const acknowledged = await arq.deliver(offer, 'Offer');
      if (this.answerReceived || this.session.signal.aborted) return;
      if (!acknowledged) {
        this.fail('No offer acknowledgment', 'Check that the other device is listening. Turn up media volume, use built-in audio, and move the devices closer.');
        return;
      }
      this.view.stage('offer', 'done');
      this.view.stage('answer', 'active');
      this.view.status('running', 'Listening for the answer', 'The other device acknowledged your offer.');
    } catch (error) {
      this.handleError(error);
    }
  }

  async receive(arq, payload, ack) {
    const label = this.initiator ? 'Answer' : 'Offer';
    this.view.log(`${label} decoded from sound (${payload.length} bytes).`);
    this.view.log(`Received ${label.toLowerCase()} ICE candidates: ${summarizeCandidates(payload)}.`);
    const ackPlayed = ack.then(() => this.view.log(`${label} acoustic ACK played.`));
    ackPlayed.catch((error) => this.handleError(error));

    if (this.initiator) {
      this.answerReceived = true;
      this.view.stage('offer', 'done');
      this.view.stage('answer', 'active');
      await this.peer.acceptAnswer(payload);
      this.session.signal.throwIfAborted();
      this.view.stage('answer', 'done');
      this.checkNetwork();
      await ackPlayed;
      // Keep listening while ICE runs so a retransmitted answer can be re-ACKed.
      return;
    }

    const answer = await this.peer.answer(payload);
    this.session.signal.throwIfAborted();
    this.view.log(`Answer ICE candidates: ${summarizeCandidates(answer)}.`);
    this.view.stage('offer', 'done');
    this.view.stage('answer', 'active');
    this.view.status('running', 'Sending the answer', 'Waiting for the other device to acknowledge the reply.');
    const acknowledged = await arq.deliver(answer, 'Answer');
    if (!acknowledged && !this.channels.has('tokens')) {
      this.fail('No answer acknowledgment', 'Check the other device’s log. It shows whether the answer decoded and whether its ACK played.');
      return;
    }
    this.view.stage('answer', 'done');
    if (!this.passed) this.checkNetwork();
    this.releaseAudio();
  }

  watchConnection() {
    const { pc } = this.peer;
    pc.oniceconnectionstatechange = () => {
      if (this.session.signal.aborted) return;
      const state = pc.iceConnectionState;
      this.view.log(`ICE: ${state}.`, state === 'failed' ? 'error' : undefined);
      if (state === 'connected' || state === 'completed') this.view.stage('ice', 'done');
    };
    pc.onconnectionstatechange = () => {
      if (this.session.signal.aborted) return;
      this.view.log(`Peer connection: ${pc.connectionState}.`);
      if (this.channels.has('tokens')) this.view.chatState(this.getChatState());
    };
  }

  checkNetwork() {
    // The browser can complete ICE while the last acoustic ACK is still playing.
    if (this.passed || this.ping) return;
    const state = this.peer.pc.iceConnectionState;
    const connected = state === 'connected' || state === 'completed';
    this.view.stage('ice', connected ? 'done' : 'active');
    if (!this.channels.has('tokens')) {
      this.view.status('running', 'Connecting over WebRTC', 'The browsers are checking their network paths and opening data channels.');
    }
    this.arm(CONNECTION_TIMEOUT, () => {
      if (this.getChatState() !== 'closed') {
        this.finishWithChat('The control channel did not open in time for the automatic test.');
      } else if (this.peer.pc.iceConnectionState === 'failed') {
        this.fail('Network path failed', 'ICE could not connect. Check that the devices can reach each other on the network.');
      } else {
        this.fail('WebRTC connection timed out', 'Check the network and the last ICE state in the session log.');
      }
    });
  }

  trackChannel(channel) {
    if (!CHANNEL_NAMES.includes(channel.label)) return;
    const opened = () => {
      if (this.session.signal.aborted || this.channels.get(channel.label) === channel) return;
      this.channels.set(channel.label, channel);
      this.view.log(`Data channel open: ${channel.label}.`);
      if (channel.label === 'tokens') {
        this.view.chatState(this.getChatState());
        this.view.status('connected', 'Connected · Chat available', 'The automatic round-trip test is checking the control channel.');
        this.checkNetwork();
        // Let any acoustic ACK already in flight finish before releasing the mic.
        if (!this.audio.signal.aborted) {
          this.audioTimer = setTimeout(() => this.releaseAudio(), this.ackGrace);
        }
      }
      if (!this.passed && !this.ping && CHANNEL_NAMES.every((name) => this.channels.get(name)?.readyState === 'open')) {
        this.testRoundTrip();
      }
    };
    channel.onmessage = ({ data }) => {
      if (this.session.signal.aborted || typeof data !== 'string') return;
      if (channel.label === 'tokens') {
        if (data.length <= CHAT_MESSAGE_LIMIT && data.trim()) this.view.chatMessage(data);
        return;
      }
      if (channel.readyState !== 'open') return;
      if (data.startsWith('ping:')) channel.send('pong:' + data.slice(5));
      if (data.startsWith('pong:')) {
        const sent = this.ping?.get(data.slice(5));
        if (sent !== undefined) this.pass(sent);
      }
    };
    if (channel.label === 'tokens') {
      channel.onclose = () => {
        if (this.channels.has('tokens') && !this.session.signal.aborted) this.view.chatState('closed');
      };
    }
    channel.onopen = opened;
    // The listener's datachannel event can already carry an open channel.
    if (channel.readyState === 'open') opened();
  }

  getChatState() {
    const channel = this.channels.get('tokens');
    const state = this.peer?.pc.connectionState;
    if (this.session.signal.aborted || channel?.readyState !== 'open' || state === 'failed' || state === 'closed') {
      return 'closed';
    }
    return state === 'disconnected' ? 'interrupted' : 'open';
  }

  sendChat(message) {
    if (this.getChatState() !== 'open') {
      throw new Error('The peer connection is unavailable.');
    }
    this.channels.get('tokens').send(message);
  }

  testRoundTrip() {
    const probes = this.ping = new Map();
    this.view.stage('ice', 'done');
    this.view.stage('ping', 'active');
    const control = this.channels.get('control');
    const sendProbe = () => {
      if (control.readyState !== 'open') return;
      const id = String(probes.size);
      probes.set(id, performance.now());
      control.send('ping:' + id);
    };
    this.view.log('Testing a round trip over the control channel.');
    this.pingTimer = setInterval(sendProbe, PING_RETRY_INTERVAL);
    this.arm(PING_TIMEOUT, () => {
      this.clearPing();
      if (this.getChatState() !== 'closed') {
        this.finishWithChat('The automatic round-trip test timed out. You can still send a message in Device chat.');
      } else {
        this.fail('Test reply timed out', 'The test message did not make a round trip and the chat channel disconnected.');
      }
    });
    sendProbe();
  }

  clearPing() {
    clearInterval(this.pingTimer);
    this.ping = null;
  }

  finishWithChat(detail) {
    this.view.stage('ping', 'failed');
    this.view.log(detail);
    this.view.status('connected', 'Connected · Chat available', detail);
    this.view.finish();
  }

  pass(sent) {
    const rtt = Math.round(performance.now() - sent);
    const seconds = ((performance.now() - this.started) / 1000).toFixed(1);
    this.passed = true;
    this.clearPing();
    clearTimeout(this.timer);
    this.view.stage('offer', 'done');
    this.view.stage('answer', 'done');
    this.view.stage('ping', 'done');
    this.view.log(`Round trip verified · ${rtt} ms · elapsed ${seconds} s.`, 'success');
    this.view.status('pass', 'Pass · Round trip verified', `Both channels opened. Test reply in ${rtt} ms · ${seconds} s since you started.`);
    this.view.finish();
  }

  arm(ms, callback) {
    clearTimeout(this.timer);
    this.timer = setTimeout(callback, ms);
  }

  handleError(error) {
    if (this.audio.signal.aborted || this.session.signal.aborted || this.channels.has('tokens')) return;
    let message = error?.message || 'An unexpected browser error interrupted pairing.';
    if (error?.name === 'NotAllowedError') message = 'Allow microphone access in browser and system settings, then try again.';
    if (error?.name === 'NotFoundError') message = 'The browser could not find a microphone.';
    this.fail('Pairing interrupted', message);
  }

  fail(title, detail) {
    if (this.session.signal.aborted || this.passed) return;
    this.view.log(`${title}. ${detail}`, 'error');
    this.view.status('fail', title, detail);
    this.view.finish(true);
    this.stop();
  }

  releaseAudio() {
    clearTimeout(this.audioTimer);
    if (this.audio.signal.aborted) return;
    this.audio.abort();
    try {
      this.link?.close();
    } finally {
      this.stream?.getTracks().forEach((track) => track.stop());
      this.context?.close().catch(() => {});
    }
  }

  stop() {
    clearTimeout(this.timer);
    this.clearPing();
    this.session.abort();
    try {
      this.releaseAudio();
    } finally {
      this.peer?.pc.close();
      if (this.channels.has('tokens')) this.view.chatState('closed');
    }
  }
}
