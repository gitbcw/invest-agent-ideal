# 发布记录：DeepSeek reasoning 守卫改挂模型实例 transport（2026-10-24，T-600 治本）

- releaseId：`20261024T020404Z-2a10bd22`，commit `2a10bd2`，installedAt 2026-10-24T02:05:51Z，known-good 已标记（accepted 02:09Z）。
- 上一个生产部署：2026-10-22T00:45Z（`20261022T004525Z-0fce96a9`，T-600 第一轮 wire 守卫 + T-597 stringify 修复）。
- 发布流程：共享工作树 14 小时静默确认（最后写入 10-23 20:16 周报产物）→ `git stash push -u`（61 项含未跟踪，沿 10-17/10-22 同规程）→ `release:snapshot create`（verify 全量 828/828 + agent-context + build + boundary 7/7）→ `stash pop` 原样恢复（无冲突）→ `release:deploy` 从干净快照树部署（未夹带任何未提交改动）。发布前另在 `git archive` 干净树上独立跑过一次全量 verify（828/828）。

## 发布内容

1. **T-600 治本（reasoning_content 400 复发）**：`model-gateway` 对 deepseek 模型改返回真实 chat 模型实例（`@ai-sdk/openai-compatible@2.0.62`，与 `@mastra/core@1.57.0` 内部 alias 同版本），reasoning wire 守卫装在实例 transport 上；Mastra 对带 `specificationVersion` 的实例原样采用。
2. 根因备档：0fce96a 的守卫挂在 gateway 配置对象的 `fetch` 字段上，但 Mastra 的 `OpenAICompatibleConfig` 只消费 `id/url/apiKey/headers`，model router 重建 provider 时丢弃 `fetch`——守卫在生产从未执行，10-22 发布后 10-22/10-23 dyk 简报 / 111 盯盘 / 111 日复盘三槽位连续两天准点复发（同签名 400）即其实证。
3. 非 deepseek 模型保持纯配置路径，行为零改动。新增直接依赖 `@ai-sdk/openai-compatible` 2.0.62（精确版本，与 Mastra 内部实例互不影响）。

## 验证证据

- 本地两轮全量：干净 `git archive` 树与官方快照流程各跑 `npm run verify`，均 828/828 + boundary 7/7；定向红→绿回归锁定缺陷形态（`resolve(deepseek)` 必须是实例 + 实例自身出站 wire body 补 `reasoning_content`）。
- 端到端实证（发布前）：生产同款网关 + 带毒历史（assistant tool_calls 无 reasoning_content；10-22 记录同形态稳定 400）经新实例路径返回 200 并正常作答。
- 发布后验收（02:05:48Z 重启点）：`/health` ok；Portal `/api/health`、`/login` 200；PM2 双进程 online（invest-agent-mastra ↺143、mastra-portal ↺31）；重启点后 app.log ERROR=0（node 按时间戳复核；初次 awk 计数 217 为已知前缀字典序误报，同 10-16 记录）；生产 dist 实证守卫实例代码在产物内且 resolve 行为正确（deepseek → v3 实例带 id、glm → 纯配置）；`.deploy/release.json` 与本发布一致；无 CODEX_ 临时 env 残留。

## 已知范围（如实标注）

- 首个自然验证点：10-26（周一）01:30Z dyk 盯盘简报 → 06:30Z 111 盯盘 → 11:00Z 111 日复盘（三槽位 cf=2 自然重试在位），观察 reasoning_content 签名归零；111 日复盘已连续两日未产出（用户不知情，失败通知滞留 awaiting_user）。
- 27 步收尾预算阈值对周报类任务的合理性拍板项仍 open（不属本发布；今晨 dyk 周复盘熔断+修复轮总耗时 ~144s，兜底代价可控）。
- 调试中顺带复现 10-18 FP-20261018-01「content should be a string or a list」签名的可能成因（tool-result output 缺 type 判别时序列化出无 content 的 tool 消息），独立 P2 挂账未展开。
- 本地 main 领先 origin 9 个提交（push 独立授权未做）。

## 回滚

- 回退本发布（恢复上一 known-good）：`npm run release:rollback -- 20261022T004525Z-0fce96a9`。
- 纯代码路径（model-gateway + 新依赖 + 回归测试），无数据迁移、无 `.env` 改动。
