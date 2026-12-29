// Video blobs live outside the JSON inspection draft so phone and server sync stay small.
const DATABASE = 'preop-inspector-video-v1';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('videos');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction(mode, operation) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('videos', mode);
      const request = operation(tx.objectStore('videos'));
      let value;
      if (request) request.onsuccess = () => (value = request.result);
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const key = (inspectionId, recordingId) => `${inspectionId}:${recordingId}`;
export const retainVideo = (inspectionId, recordingId, blob) =>
  transaction('readwrite', (store) => store.put(blob, key(inspectionId, recordingId)));
export const readVideo = (inspectionId, recordingId) =>
  transaction('readonly', (store) => store.get(key(inspectionId, recordingId)));
export const removeVideo = (inspectionId, recordingId) =>
  transaction('readwrite', (store) => store.delete(key(inspectionId, recordingId)));

export function removeInspectionVideos(inspectionIds) {
  return transaction('readwrite', (store) => {
    for (const id of new Set(inspectionIds)) {
      const request = store.openCursor(IDBKeyRange.bound(`${id}:`, `${id}:\uffff`));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
    }
  });
}

export function videoUrl(inspectionId, recordingId) {
  return `/api/video?inspection=${encodeURIComponent(inspectionId)}&recording=${encodeURIComponent(recordingId)}`;
}

export async function uploadVideo(inspectionId, recordingId, blob, context = {}) {
  const suffix = context.machineId
    ? `&machine=${encodeURIComponent(context.machineId)}&resetVersion=${context.resetVersion || 0}`
    : '';
  const url = videoUrl(inspectionId, recordingId) + suffix;
  const mime = blob.type.split(';')[0];
  const chunkSize = 2 * 1024 * 1024;
  let offset = 0;
  for (;;) {
    const chunked = Boolean(context.machineId) && blob.size > chunkSize;
    const end = chunked ? Math.min(offset + chunkSize, blob.size) : blob.size;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': mime,
        ...(chunked ? { 'Content-Range': `bytes ${offset}-${end - 1}/${blob.size}` } : {}),
      },
      body: chunked ? blob.slice(offset, end) : blob,
      signal: AbortSignal.timeout(90000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Video upload failed.');
    if (result.saved) return result;
    if (
      !chunked ||
      !Number.isInteger(result.received) ||
      result.received < end ||
      result.received >= blob.size ||
      result.received % chunkSize !== 0
    ) {
      throw new Error('Invalid video upload progress. Retry from the saved recording.');
    }
    offset = result.received;
  }
}
