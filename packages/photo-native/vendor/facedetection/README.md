# libfacedetection

Face detector by Shiqi Yu, from https://github.com/ShiqiYu/libfacedetection,
commit 6e55db2de7f008c093048cc69384d98780a60cb4. 3-clause BSD, see LICENSE.
Only the sources are kept, not the examples or build files.

Changes, so that one build runs on every machine without CPU flags:

- `facedetectcnn.h`: NEON is switched on for 64-bit ARM, SSE2 for 64-bit x86.
- `facedetectcnn.cpp`: SSE2 versions of `dotProduct` and `vecMulAdd`.
- `facedetectcnn-model.cpp`: `objectdetect_cnn` takes a const picture, as its header says.
- `facedetection_export.h`: written by hand; upstream generates it.
