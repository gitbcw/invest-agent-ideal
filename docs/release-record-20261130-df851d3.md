# 发布记录：Portal 分页崩页修复、对话产物自动打开（T-828）与绑定面板失败提示（T-824 跟进）（2026-11-30）

- 发布树：标签 `volcano-snapshot-20261130-t828`（`df851d3`）= 生产现状快照 `volcano-snapshot-20261130-pre-t828`（`9f3824d`）+ `d01a6b5` + `cc8d8a3` + `d6439b6`。安装时间 2026-11-30 09:38 CST（Portal 09:38:54 就绪，运行时 09:38:57 重启完成）。
- 上一个生产部署：2026-11-29 19:35 CST（`48c5c0c` + T-824 `0539f39`，`deploy-volcano.sh` 直接路径，仓库内无发布记录）。
- 本次未经 `release:snapshot` 包装器：生产 `.deploy/release.json` 仍是 `20261120T074807Z-0290f457`，与实际运行代码不符（11-28 起的几次直接路径部署均未更新它）。

## 背景

- `d01a6b5`：会话超过一页（100 条）后点「加载更早消息」崩页。前端读 `data.items`，接口返回的是 `data.messages`。线上此前一直存在，T-828 验收时发现。
- `cc8d8a3`（T-828）：对话中本轮新产出的文件在桌面端自动于右栏打开，其余卡片仍可点击；图片、`unsupported`、手机端，以及历史加载、上翻、切会话、刷新后靠轮询恢复的轮次都不弹。`open` 事件带 `reason: "source=auto"`，与用户点击区分。触发范围 owner 已于 11-30 裁决：只认本页亲手发起的轮次。
- `d6439b6`（T-824 跟进）：11-29 部署 T-824 后发现生产 Portal 缺 `PORTAL_RUNTIME_URL` / `PORTAL_RUNTIME_API_TOKEN`，微信与 QQ 绑定面板请求失败却只显示加载中。本次带来两点：面板失败时显示原因并可重试；Portal 生产启动缺这两项时打告警。配置文档同步补充。生产 `apps/portal/.env` 已于 11-29 19:43 补齐，本次未动。

## 为什么不走正式入口

`release:snapshot create` 要求规范仓库根、`main` 分支、工作树干净，并从 `main` HEAD 出快照。本次两个条件都不满足：owner 裁决 T-823 首版（`105b5f3`）暂不部署，而它在 `main` 上；主工作树有未提交的周报脚本与未跟踪的周报。11-29 的 T-824 部署是同一情况、同一走法。

## 发布流程

1. 用 `scripts/deploy-volcano.sh` 同一组排除规则只读拉回生产源码（2009 文件，292MB）。
2. 与 `48c5c0c` 逐文件比对：受 git 管理的部分只差 T-824 的 22 个文件和周报脚本/周报，没有其他偏差；生产上另有约 300MB 被 `.gitignore` 忽略的杂项（`.local/` 录屏、`apps/portal/.next-dev/`、`artifacts/`、`.v2c`、`.video_agent`、`.sandbox-profiles`），11-29 的部署保留了它们，本次同样原样保留、不进入同步删除范围。
3. 生产现状提交为快照 `9f3824d`（杂项不入库，但留在发布树目录里），依次 cherry-pick 三个提交。
4. 冲突两处：`apps/portal/AGENTS.md` 与 `apps/portal/src/lib/mock/connector.ts` 里 T-823 首版与 T-828 的行相邻。按「只取本次提交、不带 T-823 的行」解决；解决后发布树涉及文件里没有 `review-fixtures`、`/review`、`review-tables`、`echarts` 引用。
5. 发布树相对生产快照改 15 个文件（+564 −14），与三个提交改动总和逐行一致；与 `main` 相比只在 3 个文件上少 19 行，正是 T-823 首版在这三个文件里的内容。
6. 本地验证 → rsync dry-run → 部署 → 验收。
7. 部署窗口 09:37:37–09:38:58：早间定时任务（09:15、09:30）已跑完，下一触发在 09:55，部署期间无进行中的自动化、对话运行和待投递推送。

## 验证证据

- 发布树 `apps/portal`：`npm run typecheck` 通过；`npm test` 75/75；`npm run build` 通过，四项必需产物齐全，路由清单无 `/review`，客户端 chunk 含 `source=auto`。
- rsync dry-run（与部署脚本同一组排除）：待传 15 个文件、182KB，删除 0。实际部署同步 15 个文件、删除 0。
- 运行时源码本次零改动（15 个文件全部在 `apps/portal`），未重跑运行时测试套件。
- 发布后验收（09:39–09:40）：
  - `/health` ok；PM2 `invest-agent-mastra` online（↺158→159，pid 1109996）、`mastra-portal` online（pid 1109937），uptime 持续增长；PM2 env 无 `CODEX_` 残留。
  - Portal `/api/health` 200；`/login` 7232 字节；登录页引用的 4 个 `/_next/static` 哈希资源均 200。
  - 服务器构建产物：`BUILD_ID` `7-9bGcJTvnoifW2Qr21dD`；路由清单无 `/review`，`server/app` 无 review 目录；客户端 chunk 含 `source=auto`，不含 `review-fixtures` / `buildMockReviewTables`。
  - 六个 Portal 连接器（111 / dyk / mg / mgreplay / primary / demo）09:38:57 全部重新注册；三个微信监听（111 / dyk / mg 各 1 个账号）恢复；定时任务调度器、规则巡检（5 分钟间隔）、file-retention 调度器启动，「所有模块启动完成」。
  - 日志：`portal-error` 自 09:37:30 起 0 行；运行时重启后 `app.log` 81 行（INFO 75 / WARN 6 / ERROR 0）；`runtime-error` 自 09:37:30 起 60 行全部是 WARN，为 Portal 停机期间（09:38:06–09:38:51）六个连接器每 5 秒重连的噪声，Portal 恢复后停止。Portal 启动日志没有 `PORTAL_RUNTIME_URL … 未配置` 告警。
  - `.env` 与 `apps/portal/.env` 的 size / mtime / sha256 与部署前一致。
  - in-flight automation 0、conversation 0，活动 push job 0。
  - `node scripts/mcp-service-tools-smoke.mjs`（临时库，不碰生产数据）：ok tools=74。
  - 停机时长：Portal 09:38:06–09:38:54（48 秒）；运行时 09:38:56 停、09:38:57 起。
  - 部署脚本输出里两条 `curl: (7) Connection refused` 是重启后首次健康探测的预期噪声，脚本随后探测成功并以 0 退出。

## 已知范围（如实标注）

- T-823 首版（`105b5f3`）仍在 `main`，未部署；生产与 `main` 在 `apps/portal` 上差它的 19 行。后续再走直接路径部署时，要继续把它排除在发布树之外。
- 两个前端行为（加载更早消息不崩页、产物自动打开）只验证到构建产物与页面健康这一层，没有在生产浏览器里实测，待 owner 确认。
- 未做只读主进程 ACP 单点验收（运行时源码零改动）。
- `/api/onboarding/status` 运行时返回 404（Portal 路由与运行时不匹配），11-29 发现，未处理。
- `main` 未推送：领先 `origin/main` 31 个提交、`lan/main` 120 个（push 独立授权未做）。
- 生产目录里约 300MB 非代码杂项（见「发布流程」第 2 条）未清理，本次不在范围内。

## 回滚

- 完整回滚（恢复部署前状态，含服务器上的杂项）：`/Users/combo/MyFile/my-data/backups/invest-agent/manual-releases/20261130-pre-t828/` 是部署前生产源码的完整副本，进入该目录运行 `./scripts/deploy-volcano.sh`。
- 只回滚受控源码：`git worktree add --detach <dir> volcano-snapshot-20261130-pre-t828` 后从该目录运行 `./scripts/deploy-volcano.sh`。注意该标签不含杂项，这条路径会把服务器上的 `.local/`、`artifacts/` 等一并删除。
- 服务器 `.deploy/portal-previous-20261130T013739Z-1109116` 是上一版 Portal 构建；部署脚本在构建或验收失败时自动恢复。
- 纯代码路径，无数据迁移、无 `.env` 改动、无 schema 变更。
