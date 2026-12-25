# ADR-004：Docling / OCR 跨语言服务协议与许可清单

- **状态**：已定案（2026-12-25）
- **阻塞范围**：F17、`services/parser-service`、`@pinrag/doc-parser`、`deploy/docker-compose.yml`（`full` profile）

## 背景

F17 需要处理扫描 PDF、混合扫描页 PDF、PNG/JPEG 图片、双栏/复杂版面、跨页表格与图表。Node 生态缺少与 Docling 等价的成熟离线版面解析引擎，因此采用独立 Python 解析微服务通过内部 HTTP 与 Node API 解耦。同时需核验依赖许可、离线镜像体积与旧规划 PaddleOCR-VL 的权衡。

## 决策

1. **内部跨语言协议（HTTP + JSON）**：
   - `GET /health`：返回服务可用性、已安装引擎与版本（如 `docling`、`tesseract`、可用 OCR 语言包 `chi_sim`/`eng`、是否具备 VLM 回调）。
   - `POST /v1/parse`：鉴权 `Authorization: Bearer ${PARSER_SERVICE_TOKEN}`；接收 `X-Request-Id`、`X-Task-Id`、幂等键及 `multipart/form-data`（`file` + JSON `options`：`format`、`ocrLanguages`、`enableLayout`、`enableTableStructure`、`extractFigures`、`maxPages`、`maxPixels`、`timeoutMs`）。
   - `DELETE /v1/tasks/{taskId}`：支持取消运行中的解析任务（检查点协作退出）。
   - 响应契约（`schemaVersion: 2`）：
     - `engine`、`engineVersion`、`durationMs`；
     - `pages[]`（`pageNumber`, `width`, `height`, `coordSystem: 'top-left-pt' | 'top-left-px'`, `hasTextLayer`, `usedOcr`, `status: 'ok' | 'missing' | 'failed'`, `error`）；
     - `blocks[]`（`blockId`, `kind: 'heading' | 'paragraph' | 'table' | 'figure' | 'list'`, `text`, `page`, `bbox: [x0, y0, x1, y1]`, `readingOrder`, `table`, `evidenceOrigin: 'native_text' | 'ocr_text' | 'vlm_description'`, `ocrConfidence`, `cropBase64?`）；
     - `warnings[]`、`missingPages[]`、`complete: boolean`。
   - 原件与裁剪图通过内部受控网络流式传递；严禁接受客户端提供的宿主机任意文件路径。
2. **与旧规划 PaddleOCR-VL 对比**：

| 维度 | Docling + Tesseract + 可选 VLM | PaddleOCR-VL（旧规划） |
| --- | --- | --- |
| 许可 | Docling (MIT) / Tesseract (Apache-2.0) / tessdata (Apache-2.0) | PaddlePaddle / 权重须逐模型核验 Apache-2.0 与商业条款 |
| CPU 离线运行 | 原生支持 CPU、镜像相对可控，无需 GPU 即可启动基线 | 显著依赖 GPU/较大显存以保证吞吐与精度 |
| 版面与表格 | Docling 内置阅读顺序、标题层级与表格结构导出 | 中文手写与复杂扭曲场景识别能力更强 |
| 结论 | 默认选用 Docling + Tesseract + 可选 VLM；通过统一协议保留后续切换 PaddleOCR-VL 引擎的适配器能力 | 作为高算力 GPU 环境下的可选替换后端 |

3. **证据资格与安全约束**：
   - OCR 文本标记 `evidenceOrigin: 'ocr_text'`、`reviewStatus: 'unreviewed'`，未人工复核前**不得**直接支撑 `green / SUPPORTED`。
   - VLM 描述标记 `evidenceOrigin: 'vlm_description'`、`reviewStatus: 'unreviewed'`，未人工复核前**严禁**标绿，必须保存原图裁剪入口。
   - 限制页数（默认 ≤100）、单页像素上限（防解压炸弹）、文件大小（默认 ≤20 MB 解析上限、API 上传仍默认 5 MB 可配）与超时。
4. **许可与离线分发清单**：
   - `docling`: MIT License
   - `pytesseract`: Apache-2.0
   - `tesseract-ocr` + `tesseract-ocr-chi-sim` + `tesseract-ocr-eng`: Apache-2.0
   - `Pillow`: HPND (MIT-CMU compatible)
   - `pypdf` / `pdf2image`: BSD-3-Clause / MIT
   - 离线部署须在构建阶段预缓存 Docling layout 模型权重与 Tesseract 语言包至镜像或只读挂载卷。
