import { analyzePhoto } from './photo-analysis.mjs';

export function describeLandmarks(points, width, height) {
  const visible = index => {
    const point = points[index];
    return point && point.visibility >= 0.55 && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
  };
  const angle = (a, b, c) => {
    if (![a, b, c].every(visible)) return undefined;
    const from = index => Math.atan2((points[index].y - points[b].y) * height, (points[index].x - points[b].x) * width);
    const degrees = Math.abs(from(a) - from(c)) * 180 / Math.PI;
    return Math.round(Math.min(degrees, 360 - degrees));
  };
  const evidence = {
    basis: 'image-plane',
    visibleKeypoints: points.filter((_, index) => visible(index)).length,
    imageAnchors: Object.fromEntries([
      ['nose',0], ['leftEar',7], ['rightEar',8],
      ['leftShoulder',11], ['rightShoulder',12], ['leftWrist',15], ['rightWrist',16],
      ['leftHip',23], ['rightHip',24], ['leftKnee',25], ['rightKnee',26],
    ].filter(([,index]) => visible(index)).map(([name,index]) => [name,{
      x:Math.round(points[index].x*1000)/1000, y:Math.round(points[index].y*1000)/1000,
    }])),
  };
  for (const [side, shoulder, elbow, wrist, hip, knee, ankle] of [
    ['left', 11, 13, 15, 23, 25, 27], ['right', 12, 14, 16, 24, 26, 28],
  ]) {
    evidence[side] = {
      elbowAngle: angle(shoulder, elbow, wrist), kneeAngle: angle(hip, knee, ankle),
      ...(visible(shoulder) && visible(wrist) ? { wristAboveShoulder: points[wrist].y < points[shoulder].y } : {}),
    };
  }
  return evidence;
}

export async function analyzeReference(dataUrl, signal) {
  return analyzePhoto('pose', [dataUrl], signal);
}
