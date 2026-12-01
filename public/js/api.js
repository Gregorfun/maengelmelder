// Zugriff auf die REST-API. Fehler kommen als ApiError mit deutscher Meldung.

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const handlers = { unauthorized: () => {}, passwordChange: () => {} };
export function onAuthProblem(h) {
  Object.assign(handlers, h);
}

function handleError(status, data) {
  const err = new ApiError(data?.error || `Serverfehler (${status}).`, status, data?.code);
  if (status === 401) handlers.unauthorized();
  if (status === 403 && data?.code === 'PASSWORD_CHANGE_REQUIRED') handlers.passwordChange();
  return err;
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const opts = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin', signal };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, opts);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError('Keine Verbindung zum Server. Bitte Netzverbindung prüfen.', 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch { /* leer */ }
  if (!res.ok) throw handleError(res.status, data);
  return data;
}

/** Multipart-Upload mit Fortschrittsanzeige (XHR, weil fetch keinen Upload-Fortschritt liefert). */
export function upload(path, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      const data = xhr.response;
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(handleError(xhr.status, data));
    };
    xhr.onerror = () => reject(new ApiError('Übertragung fehlgeschlagen. Bitte Netzverbindung prüfen und erneut senden.', 0));
    xhr.ontimeout = xhr.onerror;
    xhr.send(formData);
  });
}
