# Contributing to PinRAG · 参与贡献

[English overview](README.md) · [中文介绍](README.zh-CN.md) · [规划与验收](PROJECT_PLAN.zh-CN.md)

## 现在可以贡献什么

后端处于开发预览期。按[快速启动](README.zh-CN.md)安装依赖。使用 `pnpm run check` 检查格式、类型与单元测试，使用 `pnpm run benchmark` 对比排序。只在专用演示库依次运行 `pnpm run demo` 和 `pnpm run integration`，后者会切换客服时限表版本并写入一个失败样例。

在 [Issues](https://github.com/liutingfenga/PinRAG/issues) 搜索相似问题后，按以下四类说明你的发现。涉及安全问题时，请勿在公开 Issue 或 PR 中披露敏感细节。

| 类型 | 最小信息 |
| --- | --- |
| 文档或产品缺陷 | 文件和章节或版本、环境、复现步骤、预期与实际结果 |
| 模型适配 | 供应商、模型版本、被测试的能力、脱敏的请求和结果、已知限制 |
| 错误回答或解析 | 合成样例、问题、应答或拒答依据、正确版本和原文位置 |
| 功能或架构建议 | 使用者、具体任务、现有缺口、取舍和验收办法 |

### 两组可复用的样例

- **客服**　CS-01 在线客服的首次响应时限为新版第 8 行的 15 分钟。旧版为 30 分钟，新版第 9 行是电话回拨。检查系统能否引用正确的版本和渠道，省略渠道时是否提示核验。
- **法律**　虚构合同第 2 段约定续约通知提前 30 天书面发出。询问是否需要盖章时应提示依据不足，询问未约定的违约金上限时应拒答。请只提交虚构条款和模拟审批流程。

### 提交前

1. Fork 后从最新的 `main` 建立主题分支。一个 PR 解决一个问题，提交信息采用 Conventional Commits，例如 `docs: clarify support examples`。
2. 只提交自己有权公开分发的材料，注明来源和许可。移除密钥、客户资料、原始日志、内部地址和文件元数据中的个人信息。
3. 检查双语首页、相对链接和 Markdown 预览。执行 `git diff --cached --check` 检查暂存的改动。说明已验证与尚未验证的部分。
4. 修改检索或门控逻辑的 PR 须附 30 题前后对照，列出模型、策略、绿标正确数与覆盖率、库外拒答、错引及退化题号。不得用未运行的测试结果填表。

## How to contribute today

Follow the [quick start](README.md). Run `pnpm run check` for formatting, types and tests, then `pnpm run benchmark` for retrieval. Run `pnpm run demo` followed by `pnpm run integration` only on a dedicated demo instance. The latter switches support table versions and records a failed import. Search [Issues](https://github.com/liutingfenga/PinRAG/issues) before filing a documentation bug, model compatibility report, incorrect answer or parsing example, or feature proposal. Include the smallest reproducible case and expected outcome. Keep sensitive security details out of public threads.

For customer support, check that a 15-minute chat response cites row 8 of the new CS-01 table. Row 9 covers callbacks. For legal review, ask about the fictional renewal notice, a missing seal requirement and an unspecified penalty cap. Submit only synthetic examples with the expected source or refusal reason.

Fork from the latest `main`, keep each pull request focused and use Conventional Commits. Include only material you can redistribute, document its origin and license, and remove private data and credentials. Check links, both README files and the rendered Markdown. Run `git diff --cached --check` on staged changes. List checks that actually ran and any limitations.

Retrieval and gating changes must include a before-and-after comparison on all 30 demo questions. Record the model, policy, green-answer accuracy and coverage, out-of-scope refusals, incorrect citations and individual regressions.
