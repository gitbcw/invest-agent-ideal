# 发布记录：国产链首选换挡 deepseek-flash 前置（2026-10-17）

- releaseId：`20261017T134641Z-19a338d1`，commit `19a338d`，installedAt 2026-10-17T13:48Z，known-good 已标记（accepted 13:56Z）。
- 上一个生产部署：2026-10-16T03:24Z（`20261016T032310Z-921d5870`，T-595 O2 步数末段强制收尾）。
- 发布流程：`release:snapshot create`（含 verify 全量：npm test 822/822 + agent-context + build + boundary 7）→ `release:deploy` → 验收 → accept。快照创建时工作树按规程临时 stash（用户周报脚本在途改动，部署后原样恢复，未入本发布）。

## 发布内容

1. **国产链首选换挡（owner 2026-10-17 裁决）**：上游 DeepSeek V4.1-Flash-1017 快照上线（模型名 `deepseek-flash` 与价格均不变，网关透传自动跟随），`AUTO_MODEL_CHAIN` / `IMAGE_AUTO_MODEL_CHAIN` 双链对调——deepseek-flash 升文本/图片双链国产首选，glm-5.3-flash 降次选承接降级；qwen3.8-flash 链位不变，豆包维持禁用。
2. `MODEL_DESCRIPTIONS` 与 Portal 兜底模型文案同步换档（deepseek「国产首选」/ glm「国产链次选」）。
3. 测试：路由断言全量换序（含降级级联重排：deepseek×2 → glm×3 → qwen×2），新增双链顺序 `deepEqual` 锁定。

## 验证证据

- 本地：`npm run verify` 全量通过（snapshot 流程内含）；npm test 822/822；boundary 7/7（含 mcp-service-tools）。
- 发布后验收（13:48Z 重启点）：`/health` ok；Portal `/login`、`/api/health` 200；PM2 双进程 online（invest-agent-mastra ↺139、mastra-portal ↺31）；微信三实例 monitor started（13:48:36Z）；重启点后 app.log ERROR=0；生产 dist 实证双链 `deepseek-flash → glm-5.3-flash → qwen3.8-flash → doubao(禁用)`。
- 网关实测：`deepseek-flash` 在册、最小补全正常返回（reasoning_tokens 结构照旧，`deepseek-reasoning-compat` 兼容层不受影响）。

## 已知范围（如实标注）

- **思考深度路由静默**：glm low/high 判档只在落点 `glm-5.3-flash` 时生效；deepseek 上位后，交互轮与自动化轮默认不再走该判档，深度意图由 deepseek-flash 本体 reasoning 承担（上游无 `-high` 别名，机制保持 glm 专属）。glm 作为降级承接位时判档自动恢复。
- **成本口径上移**：deepseek 峰 2/8、闲 1/4（元/百万 tokens，工作日峰谷）高于 glm 单一价 0.8/2.8；主流量切档后 token 成本口径相应上浮（周报口径 deepseek 均价约为 glm 2.7 倍）。
- **降级阈值差**：deepseek 坏证据阈值 2（glm 为 3），连续两次空响应/慢首字即降级 30 分钟回 glm——主档位更敏感的回退保护，属设计内行为。
- **首个观察窗口**：新主档未经过交易日全天验证；10-19（周一）EMPTY 家族修复验证点叠加观察（新主档下 T-317 连续计数与三用户日报）。
- 本地 main 领先 origin 4 个提交（push 独立授权）。

## 回滚

- 回退本发布（恢复上一 known-good）：`npm run release:rollback -- 20261016T032310Z-921d5870`。
- 纯代码路径（路由表常量 + 文案），无数据迁移、无配置变更、无 `.env` 改动。
