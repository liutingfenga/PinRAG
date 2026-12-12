# Contributing to PinRAG · 参与贡献

[English overview](README.md) · [中文介绍](README.zh-CN.md) · [规划与验收](PROJECT_PLAN.zh-CN.md)

## 现在可以贡献什么

项目处于规划期。欢迎提交可复现的业务案例、设计讨论、文档改进和模型兼容性证据。应用脚手架、自动测试和 30 题演示集尚未交付，目前没有可执行的本地启动命令。

在 [Issues](https://github.com/liutingfenga/PinRAG/issues) 搜索相似问题后，按以下四类说明你的发现。涉及安全问题时，请勿在公开 Issue 或 PR 中披露敏感细节。

| 类型 | 最小信息 |
| --- | --- |
| 文档或产品缺陷 | 文件和章节或版本、环境、复现步骤、预期与实际结果 |
| 模型适配 | 供应商、模型版本、被测试的能力、脱敏的请求和结果、已知限制 |
| 错误回答或解析 | 合成样例、问题、应答或拒答依据、正确版本和原文位置 |
| 功能或架构建议 | 使用者、具体任务、现有缺口、取舍和验收办法 |

### 一个可以复用的样例

虚构报价表中，旧版每托每天 5 元，新版第 8 行每托每天 6 元，第 9 行每箱每天 6 元。提出以下问题，并将原始单元格、表头与预期答案一起提交。

- 问每托每天多少钱，应引用新版第 8 行，不能引用金额相同但单位不同的第 9 行。
- 只问仓储费且未指定计费单位，应提醒核对单位。
- 问表中没有的保险费，应在生成前拒答。

### 提交前

1. Fork 后从最新的 `main` 建立主题分支。一个 PR 解决一个问题，提交信息采用 Conventional Commits，例如 `docs: clarify rate table examples`。
2. 只提交自己有权公开分发的材料，注明来源和许可。移除密钥、客户资料、原始日志、内部地址和文件元数据中的个人信息。
3. 检查双语首页、相对链接和 Markdown 预览。执行 `git diff --cached --check` 检查暂存的改动。说明已验证与尚未验证的部分。
4. 代码和评测集可用后，修改检索或门控逻辑的 PR 须附 30 题前后对照，列出模型、策略、绿标正确数与覆盖率、库外拒答、错引及退化题号。不得用未运行的测试结果填表。

## How to contribute today

The repository is in planning. There is no runnable app, test runner or 30-question evaluation set yet. Search [Issues](https://github.com/liutingfenga/PinRAG/issues) before filing a documentation bug, model compatibility report, incorrect answer or parsing example, or feature proposal. Include the smallest reproducible case and expected outcome. Keep sensitive security details out of public threads.

A useful synthetic example has an old rate of 5 per pallet per day. In the current sheet, row 8 charges 6 per pallet and row 9 charges 6 per box. Ask for the pallet rate, an ambiguous storage rate and an absent insurance fee. Identify the exact row, missing condition or reason to decline for each.

Fork from the latest `main`, keep each pull request focused and use Conventional Commits. Include only material you can redistribute, document its origin and license, and remove private data and credentials. Check links, both README files and the rendered Markdown. Run `git diff --cached --check` on staged changes. List checks that actually ran and any limitations.

Once the evaluation suite exists, retrieval and gating changes must include a before-and-after comparison on all 30 demo questions. Record the model, policy, green-answer accuracy and coverage, out-of-scope refusals, incorrect citations and individual regressions.
