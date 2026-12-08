# Ultrasound WebRTC Handshake

A standalone, build-free browser test for Buza’s speaker-to-microphone WebRTC signaling. Both devices open the same page. One announces the offer, the other replies, and both verify an encrypted WebRTC data channel with a ping and reply.

## Run on two devices

1. Serve this directory on a static **HTTPS** host and open the same URL on both devices. Keep the directory structure, including `js/vendor/`. No build, account, API key, or signaling backend is required.
2. Connect both devices to the same Wi-Fi for the baseline test. Use their built-in speakers and microphones, turn up media volume, and place the devices close together.
3. Tap **Listen** on one device and grant microphone access. Once it’s listening, tap **Start pairing** on the other and grant access there.
4. As soon as **Device chat** appears, send a message each way to exercise the second WebRTC channel. **Pass · Round trip verified** also confirms the automatic test on the control channel.
5. Compare several attempts, swap roles, and use **Copy log** to save timings and failure details.

For a single-computer preview, run `python3 -m http.server 8000 --bind 127.0.0.1` from this directory and open [localhost:8000](http://localhost:8000/). Use HTTPS for testing from a second device. A plain HTTP LAN IP does not give that browser a secure microphone context.

Run `node --test` with Node.js 22 or later to check compact SDP and the bundled codec’s PCM loopback, including recovery from a lost acoustic ACK. This test feeds synthesized audio directly into the decoder.

## Read the result

- **Audio ready** means the browser opened the microphone and initialized the sound codec. It does not measure speaker output.
- **Offer/answer decoded** and **acoustic ACK received** are logged separately so you can identify the direction that failed.
- **ICE connected** means the browsers found a network path. The default configuration uses Google’s STUN service. It has no TURN relay, so guest Wi-Fi isolation and networks without a usable direct route can block ICE after sound succeeds.
- **Round trip verified** means both ordered channels opened and the other browser echoed the test message. The reported RTT measures the data channel after connection. Elapsed time starts when you choose a role, so it includes permission prompts and any time spent waiting for the other device.
- The ggwave preset is named `ULTRASOUND_FAST`. Its near-ultrasonic tones may be audible depending on the listener and hardware. Speakers, microphones, and audio processing can all affect decoding.
- The receiver uses a ggwave sound-marker threshold of 5 (Buza defaults to 3). The waveform and wire format are unchanged. This reduces false end markers seen in synthesized 48 kHz frames. The higher threshold still needs physical-device testing.

## Source

The SDP format, WebRTC setup, acoustic framing, and stop-and-wait ACK protocol are adapted from [Buza](https://github.com/aribornstein/buza). The ggwave JavaScript/WASM bundle is vendored from Buza with [ggwave’s MIT license](js/vendor/ggwave.LICENSE).
