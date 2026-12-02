// Bildverkleinerung vor dem Upload und QR-Code-Scanner (BarcodeDetector).
import { formDialog } from './dialog.js';
import { html } from './util.js';

const MAX_DIM = 1600;

/** Verkleinert Fotos auf max. 1600 px (JPEG). Videos und GIFs bleiben unverändert. */
export async function shrinkImage(file) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || typeof createImageBitmap !== 'function') return file;
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file; // z. B. HEIC in Browsern ohne Unterstützung – Original senden
  }
  try {
    const scale = Math.min(1, MAX_DIM / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    if (!blob || (scale === 1 && blob.size >= file.size)) return file;
    const base = file.name.replace(/\.[^.]+$/, '') || 'foto';
    return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } finally {
    bmp.close?.();
  }
}

/** Hat der Browser einen eingebauten QR-Erkenner (Chrome/Edge auf Android)? */
async function nativeDetector() {
  if (!('BarcodeDetector' in window)) return null;
  try {
    const formats = await window.BarcodeDetector.getSupportedFormats();
    return formats.includes('qr_code') ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

let jsQrPromise = null;
/** jsQR (lokal ausgeliefert) nachladen – für Browser ohne BarcodeDetector, z. B. iPhone. */
function loadJsQr() {
  jsQrPromise ??= new Promise((resolve, reject) => {
    if (window.jsQR) return resolve(window.jsQR);
    const s = document.createElement('script');
    s.src = '/vendor/jsQR.js';
    s.onload = () => (window.jsQR ? resolve(window.jsQR) : reject(new Error('jsQR nicht geladen')));
    s.onerror = () => reject(new Error('QR-Erkennung konnte nicht geladen werden.'));
    document.head.append(s);
  });
  return jsQrPromise;
}

/** QR-Code in einem Bild/Video-Frame suchen. Liefert den Text oder null. */
async function decode(source, canvas, detector) {
  if (detector) {
    const codes = await detector.detect(source).catch(() => []);
    if (codes.length) return codes[0].rawValue;
    if (!(source instanceof ImageBitmap)) return null; // Live-Bild: nächster Versuch
  }
  const w = source.videoWidth || source.width;
  const h = source.videoHeight || source.height;
  if (!w || !h) return null;
  const scale = Math.min(1, 1280 / Math.max(w, h));
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const jsQR = await loadJsQr();
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}

/** Scannen ist immer möglich: live (Kamera), per Foto oder durch Eingabe der Nummer. */
export async function canScanQr() {
  return true;
}

/**
 * QR-Code lesen. Live-Kamera, wenn der Browser es erlaubt (HTTPS), sonst „Foto vom QR-Code“
 * (öffnet die Kamera-App, funktioniert auch ohne HTTPS). Zusätzlich Eingabe der Fahrzeugnummer.
 * Liefert den QR-Inhalt bzw. die eingegebene Nummer oder null.
 */
const QR_TEXTS = {
  title: 'Fahrzeug-QR-Code scannen',
  ok: 'Übernehmen',
  cancel: 'Abbrechen',
  close: 'Schließen',
  live: 'Kamera auf den QR-Aufkleber am Fahrzeug richten.',
  photoHint: 'Foto vom QR-Aufkleber aufnehmen – die Erkennung läuft danach automatisch.',
  photo: 'Foto vom QR-Code',
  manual: 'oder Kennzeichen / ID-Nr. eingeben',
  manualPh: 'z. B. SO-FB 4004 oder 1036',
  manualErr: 'QR-Code scannen oder Kennzeichen / ID-Nr. eingeben.',
  reading: 'Foto wird ausgewertet …',
  none: 'Kein QR-Code erkannt. Bitte näher heran und scharf fotografieren – oder Kennzeichen / ID-Nr. eingeben.',
  photoFail: 'Foto konnte nicht gelesen werden:',
  camFail: null, // null = deutsche Meldung mit Fehlergrund
};

/** texts: Beschriftungen in anderer Sprache (Melde-Seite), siehe QR_TEXTS. */
export function scanQr({ title, texts = {} } = {}) {
  const tx = { ...QR_TEXTS, ...texts, ...(title ? { title } : {}) };
  const live = Boolean(navigator.mediaDevices?.getUserMedia) && window.isSecureContext;
  let stream;
  let stop = false;
  let found = null;
  const canvas = document.createElement('canvas');

  const dialog = formDialog({
    title: tx.title,
    okLabel: tx.ok,
    cancelLabel: tx.cancel,
    closeLabel: tx.close,
    content: html`<div class="scanner">
      ${live ? html`<video playsinline muted autoplay></video>` : ''}
      <p class="muted small scan-hint">${live ? tx.live : tx.photoHint}</p>
      <label class="btn btn-lg btn-block ${live ? '' : 'btn-primary'}">
        <input class="visually-hidden" type="file" accept="image/*" capture="environment" data-qr-photo>📷 ${tx.photo}
      </label>
      <label class="field"><span>${tx.manual}</span>
        <input name="manual" maxlength="40" autocapitalize="characters" autocomplete="off" placeholder="${tx.manualPh}"></label>
    </div>`,
    onSubmit: (fd) => {
      const v = String(fd.get('manual') || '').trim();
      if (!v) throw new Error(tx.manualErr);
      return v;
    },
  });

  const dlg = document.querySelector('dialog.dlg:last-of-type');
  const hint = dlg.querySelector('.scan-hint');
  const finish = (value) => {
    found = value;
    dlg.querySelector('[data-close]')?.click();
  };

  dlg.querySelector('[data-qr-photo]').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    hint.textContent = tx.reading;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const value = await decode(bmp, canvas, await nativeDetector());
      bmp.close?.();
      if (value) finish(value);
      else hint.textContent = tx.none;
    } catch (err) {
      hint.textContent = `${tx.photoFail} ${err.message || err}`;
    }
  });

  if (live) {
    (async () => {
      const video = dlg.querySelector('video');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stop) return stream.getTracks().forEach((t) => t.stop());
        video.srcObject = stream;
        await video.play();
        const detector = await nativeDetector();
        while (!stop) {
          const value = await decode(video, canvas, detector).catch(() => null);
          if (value) return finish(value);
          await new Promise((r) => setTimeout(r, detector ? 200 : 350));
        }
      } catch (err) {
        video.hidden = true;
        hint.textContent = tx.camFail || `Kamera nicht verfügbar (${err.name === 'NotAllowedError' ? 'Zugriff verweigert' : err.message || err}). Bitte „Foto vom QR-Code“ nutzen oder Kennzeichen / ID-Nr. eingeben.`;
      }
    })();
  }

  return dialog.then((manual) => {
    stop = true;
    stream?.getTracks().forEach((t) => t.stop());
    return found ?? (typeof manual === 'string' ? manual : null);
  });
}

/**
 * Holt die Fahrzeugnummer aus einem gescannten QR-Inhalt:
 *  - Mängelmelder-Aufkleber: URL mit ?v=K-07
 *  - Aufkleber der Werkstatt-Plattform: „FZ-0042|Liebherr LTM 1100|KLE-AB 123“
 *  - sonst: reine Nummer
 */
export function vehicleFromQr(raw) {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.searchParams.get('v');
  } catch {
    return raw.split('|')[0].trim();
  }
}
