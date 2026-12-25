"""
PinRAG Docling / OCR Parser Microservice (ADR-004).

Protocol:
  GET  /health               -> engine availability, versions, OCR languages
  POST /v1/parse             -> multipart/form-data (`file`, `options` JSON)
  DELETE /v1/tasks/<task_id> -> cooperative task cancellation
"""

import hmac
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from urllib.parse import urlparse

MAX_PAGES = int(os.environ.get("PARSER_MAX_PAGES", "100"))
MAX_PIXELS = int(os.environ.get("PARSER_MAX_PIXELS", "40000000"))
SERVICE_TOKEN = os.environ.get("PARSER_SERVICE_TOKEN", "")
PORT = int(os.environ.get("PORT", "8081"))

# Optional runtime dependency detection (never fakes availability)
try:
    import docling  # type: ignore
    from docling.document_converter import DocumentConverter  # type: ignore

    DOCLING_AVAILABLE = True
    DOCLING_VERSION = getattr(docling, "__version__", "unknown")
except Exception:
    DOCLING_AVAILABLE = False
    DOCLING_VERSION = None

try:
    import pytesseract  # type: ignore
    from PIL import Image  # type: ignore

    TESSERACT_AVAILABLE = True
    TESSERACT_VERSION = str(pytesseract.get_tesseract_version())
    OCR_LANGUAGES = pytesseract.get_languages(config="")
except Exception:
    TESSERACT_AVAILABLE = False
    TESSERACT_VERSION = None
    OCR_LANGUAGES = []

CANCEL_LOCK = threading.Lock()
CANCELLED_TASKS: set[str] = set()


def parse_multipart(content_type: str, body: bytes) -> dict[str, bytes]:
    """Minimal safe multipart/form-data parser without deprecated cgi module."""
    boundary_token = None
    for part in content_type.split(";"):
        part = part.strip()
        if part.startswith("boundary="):
            boundary_token = part.split("=", 1)[1].strip('"').encode("utf-8")
    if not boundary_token:
        raise ValueError("MISSING_BOUNDARY")
    sep = b"--" + boundary_token
    fields: dict[str, bytes] = {}
    for chunk in body.split(sep):
        if not chunk or chunk in (b"--\r\n", b"--", b"\r\n"):
            continue
        if chunk.startswith(b"\r\n"):
            chunk = chunk[2:]
        if chunk.endswith(b"\r\n"):
            chunk = chunk[:-2]
        if b"\r\n\r\n" not in chunk:
            continue
        header_raw, payload = chunk.split(b"\r\n\r\n", 1)
        header_text = header_raw.decode("utf-8", errors="replace")
        name = None
        for line in header_text.split("\r\n"):
            if line.lower().startswith("content-disposition:") and 'name="' in line:
                name = line.split('name="', 1)[1].split('"', 1)[0]
        if name:
            fields[name] = payload
    return fields


def check_auth(header_val: str | None) -> bool:
    if not SERVICE_TOKEN:
        return False
    expected = f"Bearer {SERVICE_TOKEN}"
    return hmac.compare_digest(header_val or "", expected)


def run_parse(file_bytes: bytes, options: dict, task_id: str | None) -> dict:
    started = time.time()
    fmt = str(options.get("format", "")).lower()
    ocr_langs = options.get("ocrLanguages") or ["chi_sim", "eng"]
    max_pages = min(int(options.get("maxPages", MAX_PAGES)), MAX_PAGES)
    max_pixels = min(int(options.get("maxPixels", MAX_PIXELS)), MAX_PIXELS)

    if task_id:
        with CANCEL_LOCK:
            if task_id in CANCELLED_TASKS:
                CANCELLED_TASKS.discard(task_id)
                raise RuntimeError("TASK_CANCELLED")

    blocks: list[dict] = []
    warnings: list[str] = []
    missing_pages: list[int] = []
    engine = "pinrag-parser-service"
    engine_version = "1.0.0"

    if fmt in ("png", "jpg", "jpeg"):
        if not TESSERACT_AVAILABLE:
            return {
                "schemaVersion": 2,
                "engine": engine,
                "engineVersion": engine_version,
                "complete": False,
                "missingPages": [1],
                "warnings": ["Tesseract/Pillow 未在当前环境安装"],
                "blocks": [],
                "durationMs": int((time.time() - started) * 1000),
            }
        img = Image.open(BytesIO(file_bytes))
        width, height = img.size
        if width * height > max_pixels:
            raise ValueError("PIXEL_LIMIT")
        lang_str = "+".join(l for l in ocr_langs if l in OCR_LANGUAGES) or "eng"
        data = pytesseract.image_to_data(img, lang=lang_str, output_type=pytesseract.Output.DICT)
        text_parts = []
        confs = []
        min_x, min_y, max_x, max_y = width, height, 0, 0
        for i, word in enumerate(data.get("text", [])):
            w = word.strip()
            if not w:
                continue
            text_parts.append(w)
            conf = float(data["conf"][i])
            if conf >= 0:
                confs.append(conf / 100.0)
            x, y, bw, bh = int(data["left"][i]), int(data["top"][i]), int(data["width"][i]), int(data["height"][i])
            min_x = min(min_x, x)
            min_y = min(min_y, y)
            max_x = max(max_x, x + bw)
            max_y = max(max_y, y + bh)
        full_text = " ".join(text_parts).strip()
        if not full_text:
            missing_pages.append(1)
            warnings.append("图片中未识别到有效文字")
        else:
            avg_conf = sum(confs) / len(confs) if confs else None
            blocks.append(
                {
                    "blockId": "ocr-img-1",
                    "kind": "paragraph",
                    "text": full_text,
                    "page": 1,
                    "pageSize": {"width": width, "height": height},
                    "coordSystem": "top-left-px",
                    "bbox": [min_x, min_y, max_x, max_y],
                    "readingOrder": 0,
                    "evidenceOrigin": "ocr_text",
                    "ocrConfidence": round(avg_conf, 4) if avg_conf is not None else None,
                }
            )
        engine = "tesseract"
        engine_version = TESSERACT_VERSION or "unknown"
    elif fmt == "pdf" and DOCLING_AVAILABLE:
        import tempfile

        with tempfile.NamedTemporaryFile(suffix=".pdf") as tmp:
            tmp.write(file_bytes)
            tmp.flush()
            converter = DocumentConverter()
            result = converter.convert(tmp.name)
            doc = result.document
            order = 0
            for item, _level in doc.iterate_items():
                if task_id:
                    with CANCEL_LOCK:
                        if task_id in CANCELLED_TASKS:
                            CANCELLED_TASKS.discard(task_id)
                            raise RuntimeError("TASK_CANCELLED")
                text = getattr(item, "text", "") or ""
                if not text.strip():
                    continue
                prov = (getattr(item, "prov", None) or [None])[0]
                page_no = int(getattr(prov, "page_no", 1)) if prov else 1
                if page_no > max_pages:
                    raise ValueError("PAGE_LIMIT")
                bbox = None
                if prov and getattr(prov, "bbox", None):
                    bb = prov.bbox
                    bbox = [round(float(bb.l), 2), round(float(bb.t), 2), round(float(bb.r), 2), round(float(bb.b), 2)]
                blocks.append(
                    {
                        "blockId": f"docling-p{page_no}-{order}",
                        "kind": "paragraph",
                        "text": text.strip(),
                        "page": page_no,
                        "coordSystem": "top-left-pt",
                        "bbox": bbox,
                        "readingOrder": order,
                        "evidenceOrigin": "ocr_text" if options.get("enableOcr") else "native_text",
                        "ocrConfidence": None,
                    }
                )
                order += 1
        engine = "docling"
        engine_version = DOCLING_VERSION or "unknown"
    else:
        missing_pages.append(1)
        warnings.append(f"当前解析服务未具备 {fmt} 所需引擎（docling={DOCLING_AVAILABLE}, tesseract={TESSERACT_AVAILABLE}）")

    return {
        "schemaVersion": 2,
        "engine": engine,
        "engineVersion": engine_version,
        "complete": len(blocks) > 0 and len(missing_pages) == 0,
        "missingPages": missing_pages,
        "warnings": warnings,
        "blocks": blocks,
        "durationMs": int((time.time() - started) * 1000),
    }


class ParserHandler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, data: dict):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if urlparse(self.path).path == "/health":
            self._send_json(
                200,
                {
                    "status": "ok",
                    "engine": "docling+tesseract" if DOCLING_AVAILABLE else "tesseract" if TESSERACT_AVAILABLE else "uninitialized",
                    "engineVersion": DOCLING_VERSION or TESSERACT_VERSION or "1.0.0",
                    "doclingAvailable": DOCLING_AVAILABLE,
                    "tesseractAvailable": TESSERACT_AVAILABLE,
                    "ocrLanguages": OCR_LANGUAGES,
                    "vlmAvailable": False,
                },
            )
            return
        self._send_json(404, {"error": "NOT_FOUND"})

    def do_POST(self):
        if not check_auth(self.headers.get("Authorization")):
            self._send_json(401, {"error": "UNAUTHENTICATED"})
            return
        if urlparse(self.path).path != "/v1/parse":
            self._send_json(404, {"error": "NOT_FOUND"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 20 * 1024 * 1024:
            self._send_json(413, {"error": "PAYLOAD_SIZE_LIMIT"})
            return
        raw = self.rfile.read(length)
        try:
            fields = parse_multipart(self.headers.get("Content-Type", ""), raw)
            file_bytes = fields.get("file")
            if not file_bytes:
                raise ValueError("MISSING_FILE")
            options = json.loads(fields.get("options", b"{}").decode("utf-8"))
            result = run_parse(file_bytes, options, self.headers.get("X-Task-Id"))
            self._send_json(200, result)
        except Exception as exc:
            self._send_json(422, {"error": str(exc)})

    def do_DELETE(self):
        if not check_auth(self.headers.get("Authorization")):
            self._send_json(401, {"error": "UNAUTHENTICATED"})
            return
        path = urlparse(self.path).path
        if path.startswith("/v1/tasks/"):
            task_id = path.split("/v1/tasks/", 1)[1].strip()
            if task_id:
                with CANCEL_LOCK:
                    CANCELLED_TASKS.add(task_id)
                self._send_json(200, {"ok": True, "taskId": task_id, "cancelRequested": True})
                return
        self._send_json(404, {"error": "NOT_FOUND"})

    def log_message(self, format: str, *args):
        return


if __name__ == "__main__":
    if not SERVICE_TOKEN:
        raise SystemExit("PARSER_SERVICE_TOKEN is required")
    server = ThreadingHTTPServer(("0.0.0.0", PORT), ParserHandler)
    print(f"PinRAG parser-service listening on 0.0.0.0:{PORT} (docling={DOCLING_AVAILABLE}, tesseract={TESSERACT_AVAILABLE})")
    server.serve_forever()
