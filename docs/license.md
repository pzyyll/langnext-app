# License

Copyright 2024-2026 ZHILI CAI

Langnext is licensed under the Apache License, Version 2.0. The legal text is in [LICENSE](../LICENSE).

You may use, copy, modify, and distribute this software under that license. Keep the copyright notice and the license text with each copy that you distribute. State the changes in a modified copy. The license includes a patent grant from contributors and does not grant trademark rights. The software is provided without warranty.

## Third-Party Components and Models

Local OCR uses the following third-party libraries and downloadable model files:

- **oar-ocr / oar-ocr-core** (Apache License 2.0) — ONNX-based OCR inference pipeline.
- **LiteParse** (Apache License 2.0) — document layout and reading-order sorting logic adapted in `oar-ocr`.
- **OpenCV** 4.12.0 (BSD 3-Clause License) — DB text detection post-processing and rotated-box unclipping geometry adapted in `oar-ocr-core`.
- **Clipper** 6.4.2 (Boost Software License 1.0) — polygon offsetting logic adapted in `oar-ocr-core`.
- **PaddlePaddle PP-OCRv6 Small** (Apache License 2.0) — optional offline text detection, recognition, and dictionary assets downloaded on explicit user request from the `GreatV/oar-ocr` v0.7.0 release.
