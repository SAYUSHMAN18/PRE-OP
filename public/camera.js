// Camera streams are independent of the microphone: taking a photo leaves audio recording running.
export class Camera {
  constructor({ dialog, video, status, snap, close, onPhoto, onQR }) {
    Object.assign(this, { dialog, video, status, snap, onPhoto, onQR });
    this.stream = null;
    this.token = 0;
    this.scanTimer = null;
    close.onclick = () => this.stop();
    dialog.addEventListener('cancel', () => this.stop());
    snap.onclick = () => this.capture();
  }
  async open(mode) {
    this.stop();
    this.mode = mode;
    const token = ++this.token;
    this.dialog.showModal();
    this.snap.hidden = mode === 'qr';
    this.snap.disabled = true;
    this.status.textContent =
      mode === 'qr'
        ? 'Point the rear camera at the machine QR.'
        : 'Frame the area you are describing. Your voice recording can continue.';
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
        throw new Error(
          'Live camera needs a secure phone connection. Close this view and use “Phone camera / files” to attach a photo.',
        );
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1600 },
          height: { ideal: 1200 },
        },
        audio: false,
      });
      if (token !== this.token) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      if (token !== this.token) return;
      this.snap.disabled = false;
      if (mode === 'qr') this.scan(token);
    } catch (error) {
      if (token !== this.token) return;
      this.stream?.getTracks().forEach((track) => track.stop());
      this.stream = null;
      this.status.textContent =
        error.name === 'NotAllowedError'
          ? 'Camera permission denied. Enable camera access for this portal, or use the phone camera / files option.'
          : error.message;
    }
  }
  async capture() {
    if (!this.video.videoWidth) return;
    const token = this.token;
    this.snap.disabled = true;
    try {
      const canvas = document.createElement('canvas');
      const ratio = Math.min(1, 1600 / Math.max(this.video.videoWidth, this.video.videoHeight));
      canvas.width = Math.round(this.video.videoWidth * ratio);
      canvas.height = Math.round(this.video.videoHeight * ratio);
      canvas.getContext('2d').drawImage(this.video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.87));
      if (!blob) throw new Error('Camera did not return a photo. Try again.');
      if (token !== this.token) return;
      await this.onPhoto(new File([blob], `inspection-${Date.now()}.jpg`, { type: 'image/jpeg' }));
      if (token === this.token) this.stop();
    } catch (error) {
      if (token !== this.token) return;
      this.status.textContent = error.message;
      this.snap.disabled = false;
    }
  }
  scan(token) {
    if (token !== this.token) return;
    if (this.video.videoWidth) {
      const canvas = document.createElement('canvas');
      const ratio = Math.min(1, 800 / this.video.videoWidth);
      canvas.width = Math.round(this.video.videoWidth * ratio);
      canvas.height = Math.round(this.video.videoHeight * ratio);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(this.video, 0, 0, canvas.width, canvas.height);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = window.jsQR(pixels.data, canvas.width, canvas.height, {
        inversionAttempts: 'attemptBoth',
      });
      if (code) {
        try {
          this.onQR(code.data);
          this.stop();
          return;
        } catch (error) {
          this.status.textContent = error.message;
        }
      }
    }
    this.scanTimer = setTimeout(() => this.scan(token), 250);
  }
  stop() {
    ++this.token;
    clearTimeout(this.scanTimer);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    if (this.dialog.open) this.dialog.close();
  }
}
