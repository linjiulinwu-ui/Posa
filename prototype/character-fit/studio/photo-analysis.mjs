let queue = Promise.resolve();

async function run(feature, dataUrls, signal, region) {
  signal?.throwIfAborted();
  const images = [];
  let worker;
  try {
    for (const url of dataUrls) {
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(url)) throw Error('Expected an existing reference photo or rendered image');
      const response = await fetch(url, { signal });
      const blob = await response.blob();
      const image = await createImageBitmap(blob);
      if (region) {
        const x = Math.floor(region.x * image.width), y = Math.floor(region.y * image.height);
        const width = Math.max(1, Math.min(image.width - x, Math.ceil(region.width * image.width)));
        const height = Math.max(1, Math.min(image.height - y, Math.ceil(region.height * image.height)));
        try { images.push(await createImageBitmap(image, x, y, width, height)); }
        finally { image.close(); }
      } else images.push(image);
    }
    signal?.throwIfAborted();
    worker = new Worker(new URL('./analysis-worker.js', import.meta.url));
    return await new Promise((resolve, reject) => {
      const finish = (error, result) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        worker.terminate();
        if (error) reject(error); else resolve(result);
      };
      const abort = () => finish(signal.reason || new DOMException('Cancelled', 'AbortError'));
      const timer = setTimeout(() => finish(Error('Local image analysis timed out')), 60000);
      worker.onmessage = event => finish(null, { ...event.data,
        coordinateSpace:region ? 'crop-normalized' : 'image-normalized',
        ...(region ? { sourceRegion:region } : {}),
      });
      worker.onerror = () => finish(Error('Local image analysis could not start'));
      signal?.addEventListener('abort', abort, { once:true });
      worker.postMessage({ feature, images }, images);
    });
  } finally {
    worker?.terminate();
    images.forEach(image => image.close());
  }
}

export function analyzePhoto(feature, dataUrls, signal, region) {
  if (region && (!['x','y','width','height'].every(key => Number.isFinite(region[key])) ||
      region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0 ||
      region.x + region.width > 1 || region.y + region.height > 1)) {
    return Promise.reject(Error('Crop region must be inside the image in normalized coordinates'));
  }
  const next = queue.catch(() => {}).then(() => run(feature, dataUrls, signal, region));
  queue = next.catch(() => {});
  return next;
}
