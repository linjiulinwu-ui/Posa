const rounded = value => Math.round(value * 1000) / 1000;
const point = value => ({ x: rounded(value.x), y: rounded(value.y) });

export function summarizeHands(result) {
  return {
    status: result.landmarks.length ? 'estimated' : 'not-detected',
    hands: result.landmarks.map((landmarks, index) => ({
      detectedSide: result.handedness[index]?.[0]?.categoryName || 'unknown',
      sideConfidence: rounded(result.handedness[index]?.[0]?.score || 0),
      gesture: result.gestures[index]?.[0]?.categoryName || 'None',
      confidence: rounded(result.gestures[index]?.[0]?.score || 0),
      wrist: point(landmarks[0]),
      fingertips: [4, 8, 12, 16, 20].map(i => point(landmarks[i])),
    })),
    caveat: 'Handedness is a model prediction on the unmirrored input; verify anatomical sides against body state. A still image cannot prove waving.',
  };
}

export function summarizeFaces(result) {
  return {
    status: result.faceLandmarks.length ? 'estimated' : 'not-detected',
    faces: result.faceLandmarks.map((landmarks, index) => ({
      landmarkCount: landmarks.length,
      expressionSignals: (result.faceBlendshapes[index]?.categories || [])
        .filter(category => category.score >= 0.15 && category.categoryName !== '_neutral')
        .sort((a, b) => b.score - a.score).slice(0, 8)
        .map(category => ({ name: category.categoryName, strength: rounded(category.score) })),
    })),
    caveat: 'Expression coefficients describe the input image. They do not establish emotion or the avatar’s available expression controls.',
  };
}

export function summarizeMask(mask, width, height) {
  const labels = ['background', 'hair', 'body-skin', 'face-skin', 'clothes', 'accessories'];
  const counts = Array(labels.length).fill(0);
  let left = width, top = height, right = -1, bottom = -1;
  for (let index = 0; index < mask.length; index++) {
    const category = mask[index];
    if (category >= counts.length) continue;
    counts[category]++;
    if (category === 0) continue;
    const x = index % width, y = Math.floor(index / width);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return {
    coverage: Object.fromEntries(labels.map((label, index) => [label, rounded(counts[index] / mask.length)])),
    subjectBounds: right >= 0 ? {
      left: rounded(left / width), top: rounded(top / height),
      right: rounded((right + 1) / width), bottom: rounded((bottom + 1) / height),
    } : null,
    caveat: 'Image segmentation estimates visible regions. It cannot establish mesh collision or hidden anatomy.',
  };
}

export function summarizeObjects(result, width, height) {
  return {
    objects: result.detections.map(detection => ({
      name: detection.categories[0]?.categoryName || 'unknown',
      confidence: rounded(detection.categories[0]?.score || 0),
      bounds: {
        x: rounded(detection.boundingBox.originX / width),
        y: rounded(detection.boundingBox.originY / height),
        width: rounded(detection.boundingBox.width / width),
        height: rounded(detection.boundingBox.height / height),
      },
    })),
    caveat: 'Detected image objects are references. A chair in a photograph does not create a seat surface in the 3D scene.',
  };
}
