const DB = "m8-preservation-verified-cache",
  store = "verified",
  key = "meizu-M8-v0.9.9.23";
function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => reject(new Error("缓存被另一标签页占用"));
    request.onerror = () => reject(request.error);
  });
}
async function operation(mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode),
        request = action(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(tx.error || request.error);
    });
  } finally {
    db.close();
  }
}
export function loadSavedFirmware() {
  return operation("readonly", s => s.get(key));
}
export function saveFirmware(blob) {
  return operation("readwrite", s => s.put(blob, key));
}
export function removeSavedFirmware() {
  return operation("readwrite", s => s.delete(key));
}
