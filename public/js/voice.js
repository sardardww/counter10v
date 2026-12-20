// ============================================================================
//  voice.js - Lightweight WebRTC Mesh Voice Chat (10-20 friend lobbies)
//  * Supports TWO channels:
//      - "all"  (Hold V) : Talk with EVERYONE in the match, including ENEMIES!
//      - "team" (Hold T) : Tactical Team Radio (only teammates hear you)
//  * Instant listener mode on join (hear friends even if you have no mic)
//  * Zero-renegotiation RTCRtpSender.replaceTrack when mic is activated
//  * Per-peer track gating so enemies NEVER receive audio packets on Team chat
// ============================================================================

const RTC_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ],
};

export class VoiceChat {
  constructor({ getSocket, getMyId, getMode, getMyTeam, getPeerInfo, onUIUpdate, audioSfx }) {
    this.getSocket = getSocket;
    this.getMyId = getMyId;
    this.getMode = getMode;
    this.getMyTeam = getMyTeam;
    this.getPeerInfo = getPeerInfo;
    this.onUIUpdate = onUIUpdate;
    this.audioSfx = audioSfx;

    this.peers = new Map();        // peerId -> { id, pc, transceiver, outTrack, audio, iceQueue, makingOffer }
    this.speakers = new Map();     // playerId -> "all" | "team"
    this.mutedPeers = new Set();   // playerIds muted locally
    this.micStream = null;
    this.micBaseTrack = null;
    this.micPrompting = false;
    this.micError = "";
    this.deafened = false;         // mute all incoming voice
    this.voiceVol = 1.0;
    this.openMicMode = "";         // "" (PTT) | "all" | "team"
    this.pttChannel = "";          // "" | "all" | "team"
    this.activeChannel = "";       // effective channel currently transmitting
    this.joined = false;
    this.testingMic = false;
    this.micLevel = 0;             // 0..1 live RMS voice level
    this._analyser = null;
    this._analyserBuf = null;
    this._meterRaf = 0;

    // Hidden container for remote <audio> elements
    this.container = document.createElement("div");
    this.container.style.display = "none";
    document.body.appendChild(this.container);

    // Retry paused audio elements on any user interaction (autoplay safeguard)
    const resumeAll = () => {
      for (const p of this.peers.values()) {
        if (p.audio && p.audio.paused && p.audio.srcObject) {
          p.audio.play().catch(() => {});
        }
      }
    };
    window.addEventListener("mousedown", resumeAll, { passive: true });
    window.addEventListener("keydown", resumeAll, { passive: true });
  }

  isTeamMode() {
    const m = this.getMode();
    return m === "bomb" || m === "tdm";
  }

  isSameTeamWith(peerId) {
    if (!this.isTeamMode()) return true;
    const myTeam = this.getMyTeam();
    const info = this.getPeerInfo(peerId);
    return !!(myTeam && info && info.t === myTeam);
  }

  bindSocket(socket) {
    socket.on("voice:peer", (d) => {
      if (!d || !d.id || d.id === this.getMyId()) return;
      if (d.join) {
        this._ensurePeer(d.id);
      } else {
        this.removePeer(d.id);
      }
    });

    socket.on("voice:signal", async (d) => {
      if (!d || !d.from || d.from === this.getMyId()) return;
      const peer = this._ensurePeer(d.from);
      if (!peer) return;
      const pc = peer.pc;
      const polite = this.getMyId() > d.from;

      try {
        if (d.sdp) {
          const offerCollision = d.sdp.type === "offer" && (peer.makingOffer || pc.signalingState !== "stable");
          if (offerCollision && !polite) return;

          await pc.setRemoteDescription(new RTCSessionDescription(d.sdp));
          while (peer.iceQueue.length) {
            const c = peer.iceQueue.shift();
            try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) { /* ignore */ }
          }

          if (d.sdp.type === "offer") {
            let tr = pc.getTransceivers().find((t) => t.receiver && t.receiver.track && t.receiver.track.kind === "audio") || pc.getTransceivers()[0];
            if (tr) {
              tr.direction = "sendrecv";
              peer.transceiver = tr;
              this._attachMicToPeer(peer);
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            socket.emit("voice:signal", { to: d.from, sdp: pc.localDescription });
          }
        } else if (d.ice) {
          if (pc.remoteDescription && pc.remoteDescription.type) {
            await pc.addIceCandidate(new RTCIceCandidate(d.ice));
          } else {
            peer.iceQueue.push(d.ice);
          }
        }
      } catch (err) {
        console.warn("[voice] signal error:", err);
      }
    });

    socket.on("voice:talk", (d) => {
      if (!d || !d.id) return;
      if (d.ch) this.speakers.set(d.id, d.ch);
      else this.speakers.delete(d.id);
      this._syncPeerPlayback(d.id);
      if (this.onUIUpdate) this.onUIUpdate();
    });
  }

  joinRoom() {
    const socket = this.getSocket();
    if (!socket || this.joined) return;
    this.joined = true;
    socket.emit("voice:join", (res) => {
      if (!res || !Array.isArray(res.peers)) return;
      for (const p of res.peers) {
        if (p.id && p.id !== this.getMyId()) this._ensurePeer(p.id);
      }
      if (this.onUIUpdate) this.onUIUpdate();
    });
  }

  async ensureMic() {
    if (this.micBaseTrack && this.micBaseTrack.readyState === "live") return true;
    if (this.micPrompting) return false;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.micError = "Mic requires HTTPS or localhost";
      if (this.onUIUpdate) this.onUIUpdate();
      return false;
    }
    this.micPrompting = true;
    this.micError = "";
    if (this.onUIUpdate) this.onUIUpdate();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      this.micStream = stream;
      this.micBaseTrack = stream.getAudioTracks()[0] || null;
      if (this.micBaseTrack) {
        this.micBaseTrack.enabled = true;
        this._setupAnalyser(stream);
        for (const peer of this.peers.values()) this._attachMicToPeer(peer);
      }
      this.micPrompting = false;
      this._recomputeTransmit();
      if (this.onUIUpdate) this.onUIUpdate();
      return !!this.micBaseTrack;
    } catch (err) {
      this.micPrompting = false;
      this.micError = "Mic blocked — allow microphone in browser!";
      if (this.onUIUpdate) this.onUIUpdate();
      return false;
    }
  }

  async startPTT(channel) {
    if (this.deafened) this.deafened = false;
    const ch = (channel === "team" && this.isTeamMode()) ? "team" : "all";
    this.pttChannel = ch;
    if (!this.micBaseTrack || this.micBaseTrack.readyState !== "live") {
      const ok = await this.ensureMic();
      if (!ok) { this.pttChannel = ""; return; }
    }
    if (this.audioSfx) this.audioSfx.ptt(true);
    this._recomputeTransmit();
  }

  stopPTT(channel) {
    if (!this.pttChannel) return;
    if (channel && this.pttChannel !== channel && !(channel === "team" && !this.isTeamMode())) return;
    this.pttChannel = "";
    if (this.audioSfx && !this.openMicMode) this.audioSfx.ptt(false);
    this._recomputeTransmit();
  }

  async cycleOpenMic() {
    // Cycles: PTT ("") -> OPEN ALL ("all") -> OPEN TEAM ("team", if team mode) -> PTT ("")
    const order = this.isTeamMode() ? ["", "all", "team"] : ["", "all"];
    const idx = order.indexOf(this.openMicMode);
    const next = order[(idx + 1) % order.length];
    if (next) {
      const ok = await this.ensureMic();
      if (!ok) return;
    }
    this.openMicMode = next;
    this._recomputeTransmit();
  }

  toggleDeafen() {
    this.deafened = !this.deafened;
    if (this.deafened) {
      this.pttChannel = "";
      this.openMicMode = "";
    }
    this._recomputeTransmit();
    this.refreshTeams();
  }

  toggleMutePeer(peerId) {
    if (this.mutedPeers.has(peerId)) this.mutedPeers.delete(peerId);
    else this.mutedPeers.add(peerId);
    this._syncPeerPlayback(peerId);
    if (this.onUIUpdate) this.onUIUpdate();
  }

  setVolume(vol01) {
    this.voiceVol = Math.max(0, Math.min(1, vol01));
    for (const p of this.peers.values()) {
      if (p.audio) p.audio.volume = this.voiceVol;
    }
  }

  async toggleMicTest() {
    if (this.testingMic) {
      this.testingMic = false;
      if (this.onUIUpdate) this.onUIUpdate();
      return false;
    }
    const ok = await this.ensureMic();
    if (!ok) return false;
    this.testingMic = true;
    if (this.onUIUpdate) this.onUIUpdate();
    return true;
  }

  _setupAnalyser(stream) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || this._analyser) return;
      const ctx = new AC();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 256;
      an.smoothingTimeConstant = 0.72;
      src.connect(an);
      this._analyser = an;
      this._analyserBuf = new Uint8Array(an.frequencyBinCount);
      const sample = () => {
        this._meterRaf = requestAnimationFrame(sample);
        if (!this._analyser || (!this.activeChannel && !this.testingMic)) {
          this.micLevel = this.micLevel * 0.8;
          return;
        }
        if (ctx.state === "suspended") ctx.resume().catch(() => {});
        this._analyser.getByteTimeDomainData(this._analyserBuf);
        let sum = 0;
        for (let i = 0; i < this._analyserBuf.length; i++) {
          const v = (this._analyserBuf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / this._analyserBuf.length);
        this.micLevel = Math.min(1, rms * 4.2);
      };
      sample();
    } catch (e) { /* ignore analyser errors */ }
  }

  refreshTeams() {
    this._updateAllOutgoingTracks();
    for (const id of this.peers.keys()) this._syncPeerPlayback(id);
    if (this.onUIUpdate) this.onUIUpdate();
  }

  _recomputeTransmit() {
    let want = this.pttChannel || this.openMicMode || "";
    if (want === "team" && !this.isTeamMode()) want = "all";
    if (!this.micBaseTrack || this.micBaseTrack.readyState !== "live" || this.deafened) want = "";

    const changed = this.activeChannel !== want;
    this.activeChannel = want;
    this._updateAllOutgoingTracks();

    const myId = this.getMyId();
    if (myId) {
      if (want) this.speakers.set(myId, want);
      else this.speakers.delete(myId);
    }

    if (changed) {
      const socket = this.getSocket();
      if (socket && socket.connected) {
        socket.emit("voice:talk", { on: !!want, ch: want || "all" });
      }
    }
    if (this.onUIUpdate) this.onUIUpdate();
  }

  _shouldSendToPeer(peerId) {
    if (!this.activeChannel) return false;
    if (this.activeChannel === "all") return true;
    return this.isSameTeamWith(peerId);
  }

  _shouldHearPeer(peerId) {
    if (this.deafened || this.mutedPeers.has(peerId)) return false;
    const ch = this.speakers.get(peerId) || "";
    if (!ch) return false;
    if (ch === "all") return true;
    return this.isSameTeamWith(peerId);
  }

  _updateAllOutgoingTracks() {
    for (const peer of this.peers.values()) {
      if (peer.outTrack) {
        peer.outTrack.enabled = this._shouldSendToPeer(peer.id);
      }
    }
  }

  _syncPeerPlayback(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer || !peer.audio) return;
    const allow = this._shouldHearPeer(peerId);
    peer.audio.muted = !allow;
    peer.audio.volume = this.voiceVol;
    if (allow && peer.audio.paused && peer.audio.srcObject) {
      peer.audio.play().catch(() => {});
    }
  }

  _attachMicToPeer(peer) {
    if (!this.micBaseTrack || this.micBaseTrack.readyState !== "live" || !peer.transceiver) return;
    if (!peer.outTrack || peer.outTrack.readyState !== "live") {
      peer.outTrack = this.micBaseTrack.clone();
    }
    peer.outTrack.enabled = this._shouldSendToPeer(peer.id);
    if (peer.transceiver.sender) {
      peer.transceiver.sender.replaceTrack(peer.outTrack).catch(() => {});
    }
  }

  _ensurePeer(peerId) {
    if (this.peers.has(peerId)) return this.peers.get(peerId);
    if (typeof RTCPeerConnection === "undefined") return null;

    const socket = this.getSocket();
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const audio = document.createElement("audio");
    audio.autoplay = true;
    audio.playsInline = true;
    audio.volume = this.voiceVol;
    audio.muted = !this._shouldHearPeer(peerId);
    this.container.appendChild(audio);

    const peer = {
      id: peerId,
      pc,
      transceiver: null,
      outTrack: null,
      audio,
      iceQueue: [],
      makingOffer: false,
    };
    this.peers.set(peerId, peer);

    pc.onicecandidate = (e) => {
      if (e.candidate && socket) {
        socket.emit("voice:signal", { to: peerId, ice: e.candidate });
      }
    };

    pc.ontrack = (e) => {
      const stream = (e.streams && e.streams[0]) || new MediaStream([e.track]);
      if (audio.srcObject !== stream) {
        audio.srcObject = stream;
      }
      this._syncPeerPlayback(peerId);
      audio.play().catch(() => {});
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        // Auto-recover dropped P2P link
        if (this.getMyId() < peerId && socket && socket.connected) {
          pc.restartIce();
        }
      }
    };

    // Lower ID initiates the duplex transceiver offer cleanly (prevents glare)
    if (this.getMyId() < peerId) {
      peer.transceiver = pc.addTransceiver("audio", { direction: "sendrecv" });
      this._attachMicToPeer(peer);
      (async () => {
        try {
          peer.makingOffer = true;
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          if (socket) socket.emit("voice:signal", { to: peerId, sdp: pc.localDescription });
        } catch (err) {
          console.warn("[voice] offer error:", err);
        } finally {
          peer.makingOffer = false;
        }
      })();
    }

    return peer;
  }

  removePeer(peerId) {
    this.speakers.delete(peerId);
    const peer = this.peers.get(peerId);
    if (!peer) return;
    if (peer.outTrack) { try { peer.outTrack.stop(); } catch (e) { /* ignore */ } }
    if (peer.pc) { try { peer.pc.close(); } catch (e) { /* ignore */ } }
    if (peer.audio) { peer.audio.srcObject = null; peer.audio.remove(); }
    this.peers.delete(peerId);
    if (this.onUIUpdate) this.onUIUpdate();
  }
}
