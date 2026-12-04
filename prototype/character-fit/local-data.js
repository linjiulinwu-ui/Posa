(() => {
  const epochKey = 'posa.local-reset.epoch';
  const epoch = () => localStorage.getItem(epochKey);
  let initialEpoch;
  try { initialEpoch = epoch(); } catch {}
  let frozen = false;
  const locked = () => {
    if (frozen) return true;
    try { return epoch() !== initialEpoch; } catch { return false; }
  };
  const groups = {
    favorites: ['posa.fit.static-poses.v1'],
    memory: ['posa.memory.v1', 'posa.identity.v1'],
    feedback: ['posa.test-records.v1', 'posa.test-recording.enabled', 'posa.feedback.active.v3'],
    characters: ['posa.character.selection.v1'],
    settings: ['posa.permission.mode.v1', 'posa.web.mode.v1', 'posa.ui.language', 'posa.agent.options.v1', 'posa.idle.style'],
    agreement: ['posa.agreement.v1', 'posa.ai.consent.v1'],
  };
  const stores = {
    feedback: ['posa-feedback-v3', 'events'],
    characters: ['posa.local-characters', 'models'],
    agent: ['posa-agent-fs', 'files'],
    studio: ['posa-reference-studio-v1', 'records'],
  };
  function clearStore([name, store]) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      // If the database never existed, leave it absent for its actual owner to create.
      let absent = false;
      request.onupgradeneeded = () => { absent = true; request.transaction.abort(); };
      request.onerror = () => absent ? resolve() : reject(request.error);
      request.onblocked = () => reject(Error('Database blocked'));
      request.onsuccess = () => {
        const db = request.result;
        try {
          if (!db.objectStoreNames.contains(store)) throw Error('Store missing');
          const tx = db.transaction(store, 'readwrite');
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => { db.close(); reject(tx.error || Error('Transaction aborted')); };
          tx.objectStore(store).clear();
        } catch (error) { db.close(); reject(error); }
      };
    });
  }
  async function clear({ stop } = {}) {
    frozen = true;
    let epochFailed = false;
    try { localStorage.setItem(epochKey, crypto.randomUUID()); } catch { epochFailed = true; }
    globalThis.POSA_AI_CONSENT.withdraw();
    stop?.();
    const failed = await Promise.all([...new Set([...Object.keys(groups), ...Object.keys(stores)])].map(async name => {
      try {
        if (name === 'feedback') await globalThis.POSA_TEST?.flush();
        if (name === 'agent') {
          await globalThis.POSA_AGENT_OPS?.quiesce();
          await globalThis.POSA_PERMISSIONS?.settleModeChanges();
          if (navigator.storage?.getDirectory) {
            try { await (await navigator.storage.getDirectory()).removeEntry('agent', { recursive: true }); }
            catch (error) { if (error.name !== 'NotFoundError') throw error; }
          }
          if (globalThis.POSA_DEVICE.native()) await globalThis.POSA_DEVICE.clearAgentFiles({ resetPermission: true });
        }
        if (stores[name]) await clearStore(stores[name]);
        for (const key of groups[name] || []) localStorage.removeItem(key);
        if (name === 'settings') sessionStorage.removeItem('posa.zoom.stage-scale');
        if (name === 'studio' && epochFailed) throw Error('Cannot invalidate open studio pages');
      } catch { return name; }
      return null;
    }));
    return failed.filter(Boolean);
  }
  globalThis.POSA_LOCAL_DATA = { locked, clear };
})();
