# Posa local image analysis

The MediaPipe Tasks Vision SDK and its Apache-2.0 notice are distributed in this directory.
Model versions, official download URLs, sizes and SHA-256 digests are in manifest.json.
The five analysis models were checked against the CRC32C headers returned by their official Google Storage objects.

On-device tools load one model in a worker for a requested analysis, return a compact numerical description, and release that worker.
They analyze an uploaded reference or a version-bound render of the current digital body.
The application retains the existing full-body pose model for the image studio and the Heavy model for reference pose estimates.

Model guides

- Gesture recognition and 21 hand landmarks https://developers.google.com/edge/mediapipe/solutions/vision/gesture_recognizer
- Face landmarks and expression coefficients https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker
- Image regions for hair, skin, clothing and background https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter
- Scene object candidates https://developers.google.com/edge/mediapipe/solutions/vision/object_detector
- Image appearance embeddings https://developers.google.com/edge/mediapipe/solutions/vision/image_embedder

These models estimate visible features. Empty detections are inconclusive, especially for stylized avatars.
Appearance similarity includes background and clothing and does not establish pose correctness.
Detected chairs or props in a photograph do not create contact surfaces in the digital scene.
Expression signals do not establish emotion or add expression controls to an avatar.
