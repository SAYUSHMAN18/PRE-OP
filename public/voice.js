import { LiveDictation, dataURI } from './live-dictation.js';
// Live PCM snapshots and final recorded audio are transcribed by Python.
export class VoiceCapture {
  constructor(options) {
    this.options = options;
    this.recorder = null;
    this.stream = null;
    this.source = null;
    this.timer = null;
    this.chunks = [];
    this.recording = false;
    this.working = false;
    this.binding = null;
    this.live = null;
  }

  browserAvailable() {
    return Boolean(
      window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder,
    );
  }

  setWorking(value, message = '') {
    this.working = value;
    this.options.onBusy(value);
    if (message) this.options.onStatus(message);
  }

  setRecording(value) {
    this.recording = value;
    this.options.onRecording(value);
  }

  async start(source = 'browser', sharedStream = null) {
    if (this.recording) return this.stop();
    if (this.working) return;
    if (!this.options.canAddClip())
      return this.options.onError(
        'This item already has twelve recordings. Start a new observation or use the existing recording.',
      );
    this.binding = this.options.getBinding();
    this.baseClaim = this.options.getText?.() || '';
    this.partialText = '';
    this.setWorking(
      true,
      source === 'desktop'
        ? 'Opening this computer’s microphone…'
        : 'Requesting microphone access…',
    );
    this.options.stopReadAloud();
    try {
      if (source === 'desktop') {
        const response = await fetch('/api/microphone/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.binding),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not open the desktop microphone.');
        this.source = 'desktop';
      } else {
        if (!this.browserAvailable())
          throw new Error(
            'Live recording needs a secure phone connection and microphone permission. Use “Attach an audio recording” or type your observation until access is available.',
          );
        const binding = this.binding,
          baseClaim = this.baseClaim;
        this.live = new LiveDictation({
          onPartial: (result) => {
            if (!this.recording) return;
            this.partialText = result.text;
            this.options.onPartial?.(result, binding, baseClaim);
          },
          onState: (message) => {
            if (this.recording) this.options.onStatus(message);
          },
          onLevel: (value) => this.options.onLevel?.(value),
          onQuality: (quality) => this.options.onQuality?.(quality),
        });
        this.live.prepare();
        this.ownsStream = !sharedStream;
        this.stream =
          (sharedStream ? new MediaStream(sharedStream.getAudioTracks()) : null) ||
          (await navigator.mediaDevices.getUserMedia({
            audio: this.options.getAudioConstraints?.() || {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: false,
          }));
        if (!this.stream.getAudioTracks().some((track) => track.readyState === 'live'))
          throw new Error('The microphone is no longer available.');
        await this.live.start(this.stream, this.binding).catch((error) => {
          this.options.onStatus(error.message);
        });
        const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(
          (type) => MediaRecorder.isTypeSupported(type),
        );
        this.recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
        this.chunks = [];
        this.recorder.ondataavailable = (event) => {
          if (event.data.size) this.chunks.push(event.data);
        };
        this.recorder.onerror = () => {
          this.cleanupStream();
          this.setRecording(false);
          this.setWorking(false);
          this.options.onError('Audio capture failed. Retry or upload a recording.');
        };
        this.recorder.onstop = async () => {
          const blob = new Blob(this.chunks, {
            type: this.recorder.mimeType.split(';')[0] || 'audio/webm',
          });
          this.pcmBytes = await this.live?.finish().catch(() => null);
          this.cleanupStream();
          this.setRecording(false);
          await this.processBlob(blob, 'browser');
        };
        this.recorder.start(1000);
        this.startedAt = this.live.startedAt || new Date().toISOString();
        this.captureSettings = this.stream.getAudioTracks()[0]?.getSettings?.() || {};
        this.pcmBytes = null;
        this.source = 'browser';
      }
      this.setWorking(false);
      this.setRecording(true);
      this.options.onStatus(
        source === 'desktop'
          ? 'Recording from this computer’s microphone.'
          : 'Listening · starting live dictation…',
      );
      this.timer = setTimeout(() => {
        this.options.onAutoStop?.();
        this.stop();
      }, 120000);
    } catch (error) {
      this.cleanupStream();
      this.setWorking(false);
      this.setRecording(false);
      const message =
        error.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Enable microphone access for this portal in your phone browser, or attach a recording.'
          : error.name === 'NotFoundError'
            ? 'No microphone was found. Attach a recording or type the observation.'
            : error.message;
      this.options.onStatus(message);
      this.options.onError(message);
    }
  }

  cleanupStream() {
    this.live?.stop();
    clearTimeout(this.timer);
    if (this.ownsStream) this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.ownsStream = false;
  }

  async stop() {
    clearTimeout(this.timer);
    if (!this.recording || this.working) return;
    if (this.source === 'desktop') {
      this.setWorking(true, 'Saving the desktop recording…');
      try {
        const response = await fetch('/api/microphone/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.binding),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Desktop recording could not be saved.');
        this.setRecording(false);
        await this.processData(result.audio, 'desktop-python');
      } catch (error) {
        this.setRecording(false);
        this.setWorking(false);
        this.options.onError(error.message);
      }
    } else if (this.recorder?.state === 'recording') {
      this.setWorking(true, 'Finalizing your transcript…');
      this.recorder.stop();
    }
  }

  async upload(file) {
    if (this.recording || this.working) return;
    if (!this.options.canAddClip())
      return this.options.onError('This item already has twelve recordings.');
    this.binding = this.options.getBinding();
    this.setWorking(true, 'Reading the audio recording…');
    try {
      if (file.size > 12 * 1024 * 1024)
        throw new Error('Keep audio files under 12 MB and two minutes.');
      const types = {
        wav: 'audio/wav',
        webm: 'audio/webm',
        ogg: 'audio/ogg',
        mp3: 'audio/mpeg',
        m4a: 'audio/mp4',
        mp4: 'audio/mp4',
      };
      const type = types[file.name.split('.').pop().toLowerCase()];
      if (!type) throw new Error('Choose WAV, WebM, Ogg, MP3, or M4A audio.');
      await this.processBlob(new Blob([file], { type }), 'uploaded-audio');
    } catch (error) {
      this.setWorking(false);
      this.options.onError(error.message);
    }
  }

  async processBlob(blob, source) {
    try {
      if (!blob.size) throw new Error('No audio was captured. Record for at least one second.');
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read the recording.'));
        reader.readAsDataURL(blob);
      });
      await this.processData(data, source);
    } catch (error) {
      this.setWorking(false);
      this.options.onError(error.message);
    }
  }

  async processData(audio, source) {
    const clip = { audio, source, createdAt: new Date().toISOString(), transcribed: false };
    if (source === 'browser') {
      if (this.pcmBytes) clip.pcmAudio = dataURI(this.pcmBytes);
      clip.capturedAt = this.startedAt;
      clip.captureSettings = this.captureSettings;
      clip.transcriptionSource = clip.pcmAudio ? 'lossless-pcm' : 'original-recorder';
      clip.baseClaim = this.baseClaim;
      clip.livePreviewText = this.partialText;
      clip.previewClaim = this.options.getText?.() || this.baseClaim;
    }
    this.options.onClip(clip, this.binding);
    await this.transcribe(clip);
  }

  async retry(clip) {
    if (!clip || clip.transcribed || this.recording || this.working) return;
    this.binding = this.options.getBinding();
    await this.transcribe(clip);
  }

  async transcribe(clip) {
    this.setWorking(true, 'Finalizing the transcript. You can keep adding photos…');
    try {
      const response = await fetch('/api/transcribe', {
        signal: AbortSignal.timeout(180000),
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.binding,
          audio: clip.pcmAudio || clip.audio,
          language: this.binding.language || 'en',
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        clip.failureDiagnostics = result;
        throw new Error(result.error || 'Transcription failed.');
      }
      await this.options.onTranscript(result, clip, this.binding);
      if (clip.pcmAudio) {
        clip.transcriptionAudioSha256 = result.audioSha256 || '';
        delete clip.pcmAudio;
      }
      this.options.onStatus(
        'Final context-aware transcript ready. Play the recording and check names, numbers, locations, and any “no / not” before saving.',
      );
    } catch (error) {
      this.options.onStatus(
        'Recording retained. Retry transcription, upload another recording, or type the observation.',
      );
      this.options.onError(
        error.message || 'Could not connect to the Python transcription service.',
      );
    } finally {
      this.setWorking(false);
      this.options.onEvidenceUpdated?.();
    }
  }
}
