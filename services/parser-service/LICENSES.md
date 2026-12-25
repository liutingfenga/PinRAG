# Parser Service Licenses & Offline Distribution Manifest (ADR-004)

| Dependency | Version | License | Notes |
| --- | --- | --- | --- |
| `docling` | 2.31.0 | MIT | Layout & table structure extraction (pre-cache model weights for air-gapped builds) |
| `pytesseract` | 0.3.13 | Apache-2.0 | Python wrapper for Tesseract |
| `tesseract-ocr` | Debian Bookworm | Apache-2.0 | OCR binary |
| `tesseract-ocr-chi-sim` / `eng` | Debian Bookworm | Apache-2.0 | Simplified Chinese & English tessdata |
| `Pillow` | 11.2.1 | HPND (MIT-CMU) | Image loading & dimension checks |

For offline deployment, mirror wheels and pre-fetch Docling model artifacts into a read-only mounted volume.
Compare against PaddleOCR-VL if GPU inference is available and handwritten Chinese accuracy is prioritized.
