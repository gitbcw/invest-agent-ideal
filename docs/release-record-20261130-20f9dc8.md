# 发布记录：Excel 产物自动在右栏打开（T-828 跟进修复，2026-11-30 第二次部署）

- 发布树：标签 `volcano-snapshot-20261130-t828-xlsx`（`20f9dc8`）= 当日第一次的发布树 `volcano-snapshot-20261130-t828`（`df851d3`）+ `9102f67`（判定修复）+ `929eaf5`（浏览器验收脚本）。安装时间 2026-11-30 10:44 CST（Portal 10:44:31 就绪，运行时 10:44:34 重启完成）。
- 上一个生产部署：2026-11-30 09:38（`df851d3`，见 [release-record-20261130-df851d3.md](./release-record-20261130-df851d3.md)）。
- 与第一次一样走 `scripts/deploy-volcano.sh` 直接路径，未经 `release:snapshot` 包装器；生产 `.deploy/release.json` 仍是 `20261120T074807Z-0290f457`。

## 背景

owner 10:11 用 111 账号在 Portal 对话里让助手生成了一份 Excel（`2026-11-30-板块涨幅统计.xlsx`），右栏没有自动打开。10:16 手动点卡片后右栏正常。

这不是部署没生效，是 T-828 的判定规则有缺陷：

- 「能否自动打开」只看运行时给的持久化 `previewMode`，xlsx 的值是 `unsupported`，于是被当成「打开也只会看到暂不支持预览」排除。
- 但右栏实际能渲染 xlsx：`api/artifacts/[artifactId]` 按 `isXlsxFile` 把工作簿解析成表格，`ArtifactViewer` 有 `workbook` 分支。规则的前提对 xlsx 不成立。
- 排除项：浏览器加载的是新前端（10:11:17 有页面加载），那一轮是本页亲手发起（10:11:43 发送、10:14:15 完成，期间无重载）。
- 漏测原因：T-828 上线时的浏览器验收没有 xlsx 的 mock 夹具，`mock:artifact=` 只支持 md / html / png / csv / bin。

## 发布内容

1. `canAutoOpen` 改为：图片不弹；其余只要 `previewMode` 不是 `unsupported`，或 `isXlsxFile` 为真就弹。与产物接口同一个判定。右栏渲染、卡片点击路径不变。
2. mock 夹具新增 `xlsx` 模式（`mock:artifact=xlsx`）：`previewMode` 同生产一样是 `unsupported`，字节由 ExcelJS 在 mock 启动时生成。
3. 浏览器验收入库：`scripts/acceptance-auto-open-browser.mts` 与 `npm run acceptance:auto-open-browser`，在本机 mock 模式里发 xlsx / bin / html 三轮，断言右栏是否自动打开、工作簿是否渲染成表格、`open` 事件是否带 `source=auto`。
4. 同步 `apps/portal/AGENTS.md` 的规则文字、`MANUAL_TESTING.md` 与 `docs/current-state.md`。

## 验证证据

- 单元测试 `tests/artifact-auto-open.test.ts` 由 21 条增至 27 条，其中一条用 10:14 那条回复的真实 `metadata` 形状经 `toView` → `observeAutoOpenFrame` 断言。修复前 4 条失败；修复后全过；临时撤掉修复时 4 条重新变红。
- 浏览器端到端 A/B（同一环境、同一脚本各跑两遍）：规则取 `df851d3` 时 4/7，失败的正是 xlsx 三项（右栏未打开、无表格、无 `source=auto` 事件），bin 不开、html 开；换上修复后 7/7，表格渲染出「板块|涨幅 / 半导体|3.2 / 光伏|-1.1 / 白酒|0.4」。入库后的脚本在发布树副本上再跑一遍 7/7。
- 发布树 `apps/portal`：`npm run typecheck` 通过；`npm test` 81/81；`npm run build` 通过，四项必需产物齐全，路由清单无 `/review`。
- 本机 rsync 是 openrsync，dry-run 输出不可靠（同一命令一次只列变化的文件、一次列出全部）。改用两端校验和清单比对：部署前 2013 个文件里 2004 个与生产逐字节一致，不同的恰好是预期的 9 个（8 改 1 增）；部署后 2013 个全部一致。
- 部署窗口 10:43:20–10:44:35：无进行中的自动化、对话运行和待投递推送；下一次定时触发在 11:00。09:38 重启后的 09:55、10:00 两个盯盘任务均已成功。
- 发布后验收（10:44–10:46）：
  - `/health` ok；PM2 `invest-agent-mastra` online（↺159→160，pid 1139048）、`mastra-portal` online（pid 1138995）；PM2 env 无 `CODEX_` 残留。
  - Portal `/api/health` 200；`/login` 7232 字节；4 个 `/_next/static` 哈希资源均 200。
  - 服务器构建：`BUILD_ID` `nv3UTeN9zgY1BWtetu5Sm`；路由清单无 `/review`；含 `source=auto` 的客户端 chunk 同时含 xlsx 的 MIME 常量，即修复已进入构建。
  - 六个 Portal 连接器 10:44:34 全部重新注册；三个微信监听恢复；调度器启动，「所有模块启动完成」。
  - 日志：`portal-error` 自 10:43 起 0 行；`runtime-error` 60 行全部是 WARN，为 Portal 停机期间连接器每 5 秒重连的噪声，Portal 恢复后停止；重启后 `app.log` ERROR 0；没有 `PORTAL_RUNTIME_URL … 未配置` 告警。
  - `.env` 与 `apps/portal/.env` 的 size / mtime / sha256 与部署前一致。
  - in-flight automation 0、conversation 0，活动 push job 0。
  - rsync 实际传输约 340KB（speedup 580x）。部署脚本输出里两条 `curl: (7) Connection refused` 是重启后首次健康探测的预期噪声。
- 停机时长：Portal 10:43:44–10:44:31（47 秒）；运行时 10:44:33 停、10:44:34 起。

## 已知范围（如实标注）

- 生产的真实 Excel 场景只验证到「修复在构建里」和「本地 mock 端到端通过」，等 owner 再发一轮生成 Excel 的对话确认。
- Word、zip 等右栏渲染不了的文件仍然不自动打开，这是预期行为。
- T-823 首版（`105b5f3`）仍未部署，仍在 `main` 上。
- `main` 未推送：领先 `origin/main` 34 个提交、`lan/main` 123 个。
- 过程中的一次失误，已处理：给回滚基底写的 `README.txt` 被带进了发布树目录，校验和清单比对时发现，部署前已删除，没有同步到生产。

## 回滚

- 回退到第一次部署后的状态（`df851d3`）：`git worktree add --detach <dir> volcano-snapshot-20261130-t828`，从该目录运行 `./scripts/deploy-volcano.sh`。该标签不含服务器上的杂项，这条路径会把 `.local/`、`artifacts/` 等一并删除。
- 保留杂项的精确回滚：把 `/Users/combo/MyFile/my-data/backups/invest-agent/manual-releases/20261130-pre-t828/` 复制一份，用 `git archive volcano-snapshot-20261130-t828` 解出的受控文件覆盖进去，再从该目录部署。
- 只撤销这一条规则：`git revert 9102f67` 后按上面的方式发布。
- 服务器 `.deploy/portal-previous-20261130T024323Z-1138225` 是本次之前的 Portal 构建，部署脚本在构建或验收失败时自动恢复。
- 纯代码路径，无数据迁移、无 `.env` 改动、无 schema 变更。
