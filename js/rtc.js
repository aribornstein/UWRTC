import { packSignal, unpackSignal } from './sdp.js';

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
export const CHANNEL_NAMES = ['control', 'tokens'];

export class RTCPeer {
  constructor(initiator, signal, onChannel) {
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.signal = signal;
    if (initiator) {
      for (const name of CHANNEL_NAMES) onChannel(this.pc.createDataChannel(name, { ordered: true }));
    } else {
      this.pc.ondatachannel = ({ channel }) => onChannel(channel);
    }
  }

  async offer() {
    await this.pc.setLocalDescription(await this.pc.createOffer());
    return packSignal(await this.gatherCandidates());
  }

  async answer(offer) {
    await this.pc.setRemoteDescription(unpackSignal(offer, 'offer'));
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    return packSignal(await this.gatherCandidates({ fast: true }));
  }

  async acceptAnswer(answer) {
    await this.pc.setRemoteDescription(unpackSignal(answer, 'answer'));
  }

  // Buza bundles the candidates gathered by the deadline into one signal.
  // The acoustic answer takes a shorter snapshot to reduce turnaround time.
  gatherCandidates({ fast = false } = {}) {
    this.signal.throwIfAborted();
    if (this.pc.iceGatheringState === 'complete') return Promise.resolve(this.pc.localDescription);

    return new Promise((resolve, reject) => {
      let grace;
      const deadline = setTimeout(finish, fast ? 1200 : 2500);
      const pc = this.pc;
      const signal = this.signal;

      function cleanup() {
        clearTimeout(deadline);
        clearTimeout(grace);
        pc.removeEventListener('icegatheringstatechange', onChange);
        pc.removeEventListener('icecandidate', onCandidate);
        signal.removeEventListener('abort', onAbort);
      }

      function finish() { cleanup(); resolve(pc.localDescription); }
      function onChange() { if (pc.iceGatheringState === 'complete') finish(); }
      function onCandidate({ candidate }) {
        if (!candidate) finish();
        else if (fast && !grace) grace = setTimeout(finish, 300);
      }
      function onAbort() { cleanup(); reject(signal.reason); }

      pc.addEventListener('icegatheringstatechange', onChange);
      pc.addEventListener('icecandidate', onCandidate);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}
