// Classic worker permits the SDK to import its local WASM loader with importScripts.
// Each request gets a separate worker, so WASM memory is released after inference.
self.onmessage = async ({ data }) => {
  let model;
  try {
    const vision = await import('./vendor/vision_bundle.mjs');
    const summary = await import('./analysis-summary.mjs');
    const files = await vision.FilesetResolver.forVisionTasks(new URL('./vendor/wasm', self.location.href).href);
    const names = {
      pose: 'pose_landmarker_heavy.task',
      hands: 'gesture_recognizer.task', face: 'face_landmarker.task',
      silhouette: 'selfie_multiclass_256x256.tflite',
      scene: 'efficientdet_lite2.tflite', similarity: 'mobilenet_v3_large.tflite',
    };
    if (!Object.hasOwn(names, data.feature)) throw Error('Unsupported image analysis');
    const baseOptions = {
      modelAssetPath: new URL('./vendor/' + names[data.feature], self.location.href).href,
      delegate: 'CPU',
    };
    const image = data.images[0];
    let result;
    switch (data.feature) {
      case 'pose': {
        model = await vision.PoseLandmarker.createFromOptions(files, {
          baseOptions, runningMode:'IMAGE', numPoses:2,
        });
        const { landmarks } = model.detect(image);
        if (landmarks.length !== 1) {
          result = { status:landmarks.length ? 'multiple-people' : 'no-person' };
          break;
        }
        const { describeLandmarks } = await import('./reference-analysis.mjs');
        result = describeLandmarks(landmarks[0], image.width, image.height);
        result.status = result.visibleKeypoints >= 6 ? 'estimated' : 'low-visibility';
        break;
      }
      case 'hands':
        model = await vision.GestureRecognizer.createFromOptions(files, { baseOptions, runningMode:'IMAGE', numHands:2 });
        result = summary.summarizeHands(model.recognize(image));
        break;
      case 'face':
        model = await vision.FaceLandmarker.createFromOptions(files, {
          baseOptions, runningMode:'IMAGE', numFaces:2, outputFaceBlendshapes:true,
        });
        result = summary.summarizeFaces(model.detect(image));
        break;
      case 'silhouette': {
        model = await vision.ImageSegmenter.createFromOptions(files, {
          baseOptions, runningMode:'IMAGE', outputCategoryMask:true, outputConfidenceMasks:false,
        });
        const segmented = model.segment(image);
        try {
          result = summary.summarizeMask(segmented.categoryMask.getAsUint8Array(),
            segmented.categoryMask.width, segmented.categoryMask.height);
        } finally {
          segmented.categoryMask?.close();
          segmented.confidenceMasks?.forEach(mask => mask.close());
        }
        break;
      }
      case 'scene':
        model = await vision.ObjectDetector.createFromOptions(files, {
          baseOptions, runningMode:'IMAGE', maxResults:8, scoreThreshold:0.4,
        });
        result = summary.summarizeObjects(model.detect(image), image.width, image.height);
        break;
      case 'similarity': {
        if (data.images.length !== 2) throw Error('Two images are required');
        model = await vision.ImageEmbedder.createFromOptions(files, {
          baseOptions, runningMode:'IMAGE', l2Normalize:true, quantize:false,
        });
        const first = model.embed(image).embeddings[0];
        const second = model.embed(data.images[1]).embeddings[0];
        result = {
          appearanceCosineSimilarity: Math.round(vision.ImageEmbedder.cosineSimilarity(first, second) * 1000) / 1000,
          caveat:'Appearance similarity includes clothing, background and composition. It is not a pose accuracy or beauty score.',
        };
        break;
      }
    }
    self.postMessage({ status:'estimated', basis:'image-analysis', feature:data.feature, ...result });
  } catch (error) {
    self.postMessage({ status:'unavailable', feature:data.feature, reason:String(error.message || error).slice(0, 200) });
  } finally {
    model?.close();
    data.images.forEach(image => image.close());
    self.close();
  }
};
