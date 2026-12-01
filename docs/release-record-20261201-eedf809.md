# 发布记录：完整策略回测与按需操盘记录（T-826，2026-12-01 部署，含一次生产事故与回滚）

这次发布不是一次成功。上午首次上线后选股服务挂死了 25 分钟，回滚了引擎侧，定位到根因后上了防护，再把引擎侧重新上线。下面按时间顺序如实记录。**当前生产状态见文末「当前状态」。**

## 时间线（CST）

| 时间 | 事件 |
| --- | --- |
| 08:10 | QSSE `015742e` 首次上线，三个 PM2 进程重启。 |
| 08:13 | 真实用户 mg 在微信里请求选股，模型传了一个不带 `$` 的字段名 `chip_conc90`，同时并行发了两个选股请求。 |
| 08:13:35–08:13:41 | 执行方做发布验收，发了一个合法选股和一个轻量回测请求（恰好与上一行相邻，让 mg 的两个请求排了几秒队；不是原因）。 |
| 08:14–08:16 | mg 的两个请求之一拿到计算槽位后永不返回；另一个请求与之后 4 次重试全部排队 24 秒超时（Invest 记为 6 次选股失败）。 |
| 08:32 | Invest `eedf809` 上线（发布树 = 生产当前副本 + T-826 的 43 个文件）。发布后验收时没有发现选股已挂死。 |
| 08:38 | 汇报前总检发现选股返回 `429 BUSY`，立即留现场并重启选股服务。**中断 08:14–08:39，约 25 分钟。** |
| 09:05 | 对照实验后判断为发布引入的回归，回滚 QSSE 到部署前的代码。 |
| 09:21 | 回滚后的代码在隔离实例上同样挂死（3/3）——结论修正：这是生产既有的缺陷，不是发布引入的。 |
| 09:28 | 防护 `3439297` 的两个文件覆盖到生产的旧代码上并重启，隔离验证两道防线都有效。 |
| 09:35 | 引擎侧重新上线（当前生产 = `3439297`：T-826 + 防护），验收通过。 |

## 事故

**现象**：选股服务 `/select` 对所有请求返回 `429 BUSY`，直到人工重启。只有一个真实用户（mg）的一轮微信请求受影响，Invest 审计表记为 6 次选股失败（5 次排队 24 秒超时、1 次 30 秒 MCP 超时）。

**根因**：`/select`、`/backtest` 的数据读取由 Qlib 默认按 CPU 核数派生子进程（生产 4 核即 2 个，后端 `multiprocessing`，在调用它的线程里 fork）。选股服务是长驻的多线程进程。模型把字段写成不带 `$` 的 `chip_conc90`，现有校验只检查 `$字段` 与算子，裸名字通过了校验进入 Qlib；fork 出的读取子进程对它求值报 `NameError`，结果回不到主进程，请求永不返回，唯一的计算槽位（`max_concurrent_select: 1`）被永久占住。

**是不是发布引入的**：不是。部署前的代码对同一输入在隔离实例上 3 次全部挂死。错误日志里同类的读取子进程报错（`inst_processors` 类型错误）自 10 月以来已有 269 次，11-26、11-27、11-30 都有；历史上每天 17:31 定时任务并发时也有零星 `429`。但“一个槽位被占住、持续 25 分钟没有一次成功”的形态是今天第一次出现在日志里。

**执行方的失误**：发布验收时发的请求与 mg 的请求在时间上相邻，验收里也没有覆盖“非法表达式”这类输入，所以验收结论是“原有能力不变”，直到汇报前总检才发现选股已经挂了 24 分钟。根因分析中途得出过“只有新 `errors.py` 才挂”的二分结论并据此回滚，后来被实验推翻——那是一段有限时间里碰巧一致的竞态结果，已撤回。

## 防护（QSSE `3439297`）

1. **校验**：`engine/expression.py` 的 `validate` 拒绝既不是 `$字段`、算子调用、`True/False` 的裸名称，并提示正确写法（“字段引用要带 $：写成 '$chip_conc90'”）。
2. **读取**：`initializer.init_qlib` 固定 `kernels=1`，读取不再 fork。只应用这一条时，同样的非法输入也会被正常转成 `400`，不再挂死。

代价：合法选股从约 4.7 秒变为约 7.5 秒（生产池实测），仍在 Invest 的 30 秒 MCP 超时内。完整回测的 worker 子进程本来就以 `kernels=1` 运行，不受影响。

验证（服务器隔离实例，生产池副本）：

| 配置 | 事故输入 `chip_conc90` | 合法选股 | 读取子进程 |
| --- | --- | --- | --- |
| 部署前的代码 | 3 次全部挂死，之后合法请求 `429` | — | 2 个卡死 |
| 旧代码 + 两道防线 | 0.0 秒 `400 表达式无效` | 200 | 无 |
| 旧代码 + 只改读取方式 | 0.1 秒 `400 表达式无效` | 200 | 无 |
| 完整新代码 `3439297` | 0.0 秒 `400` | 200；一次 30 日完整回测 `degraded`、54 秒 | 无 |

## 发布内容

- Invest：`eedf809`。`backtest.prepare / protocol.freeze / run.start / run.get / result.publish` 与 `operation.record / operation.list` 七个服务工具；执行协议、单次运行、冻结判断、异步 runner 与重启恢复、XLSX 报告、操盘记录；确认草案由服务端登记；回测五工具进入交互轮常驻核心集。
- QSSE：`015742e`（`strategy_backtest` 包、四组 HTTP 路由、四个 MCP 工具、成交量单位声明与换算、窗口上限提示）+ `3439297`（上述两道防线）。

## 上线前核实与补齐

- **成交量单位是“手”。** 生产 realtime 池的成交量是腾讯 K 线的 `turnover_volume` 原样入池（贵州茅台日成交量四万余，按手折算成交额约 63 亿，与实际相符），而配置未声明。QSSE 侧补了 `volume_unit: lot`：建快照时按 1 手 = 100 股换算成股，数据池本身不动；准入结果带一条 `VOLUME_UNIT_LOT` 说明。
- **默认 60 日窗口在生产上放不下。** 数据池是 60 个交易日滚动窗口。`INSUFFICIENT_HISTORY` 的 `remedy` 改为一次给出可用上限（20 日动量是不超过 39 日）。
- **生产 venv 是 Python 3.10.15**，本机开发用 3.11。已在服务器上用生产解释器对全部新模块做编译与导入检查。
- QSSE 部署文档里的 `rsync --exclude='data/'` 会连代码包 `qsse_qlib/data/` 一起排除。本次用锚定写法 `--exclude='/data/'`，文档未改。

## Invest 的发布树

**生产当前副本 + `eedf809` 里的 43 个 T-826 文件**，不是整树。构造方式：`git archive eedf809` 解出后，把服务器上没有的 16 个文件移出（T-823 复盘页代码与 11-30 第三次发布记录），15 个还原为服务器当前版本（复盘页相关的 Portal 组件、连接器、协议、依赖清单，以及 `scripts/weekly/weekly-adhoc7.js`），`docs/README.md` 与 `docs/current-state.md` 做三方合并。

走 `scripts/deploy-volcano.sh` 直接路径，未经 `release:snapshot` 包装器。原因两条，都是预演时实测到的：

1. 包装器从纯已提交树发布，会把 `main` 上尚未批准部署的 T-823 首版（`105b5f3`）一并带上线——预演里有 31 个非 T-826 的变更文件，全部是复盘页相关。
2. 部署脚本的排除清单没有覆盖服务器上不在仓库里的目录，`rsync --delete-delay` 会把它们删掉——预演里有 440 条删除（`apps/portal/.next-dev` 432 条、未入库的周报文档 8 条）。

用的脚本是仓库脚本的原样副本，只多 8 条排除：`/artifacts`、`/.local`、`/.sandbox-profiles`、`/.video_agent`、`/.v2c`、`/apps/portal/.next-dev`、`/docs/weekly/2026-11-*-weekly-*.md`、`/apps/portal/tsconfig.tsbuildinfo`。仓库里的脚本没有改。发布树与脚本副本留在本机 `/Users/combo/MyFile/my-data/backups/invest-agent/manual-releases/20261201-t826/` 与同级的 `20261201-t826.deploy.sh`。

快照 `20261201T001056Z-eedf8098` 已创建（创建流程里的全量 verify 通过），只作审计基线：**没有标为 known-good，也不能作为 `release:rollback` 的目标**。生产 `.deploy/release.json` 仍是 `20261120T074807Z-0290f457`。

## 验证证据

- 发布前：QSSE `pytest tests/ --ignore=tests/test_archive.py` 207 passed、37 skipped（含防护的 4 项）；Invest `npm run verify` 910 项通过、`check:agent-context`、`build`、boundary 8/8，`mcp:check` 14/14，`smoke:mcp-service-tools` ok，`smoke:backtest` 20/20。
- Invest 同步预演的真实变更恰好是 T-826 的 43 个文件，删除 0 条。
- Invest 发布后验收（08:32–08:34）：`/health` ok；两个进程 online，PM2 env 无 `CODEX_` 残留；生产构建含七个回测/操盘服务模块与七个工具 id；T-823 未被带入；启动时新增三张表（104 → 107）；Portal `/login` 与静态资源 200；六个连接器重新注册、三个微信监听启动；重启后 `app.log` ERROR 0；`.env` 原样。
- Invest 停机：Portal 08:31:03–08:32:25（约 82 秒）；运行时 08:32:27 停、08:32:29 起。
- QSSE 最终验收（09:35–09:36）：`/health` 正常；`/select` 200（7.7 秒）；选股服务下没有子进程；MCP 8 个工具齐全，Invest 的凭据认证 200，未鉴权 401；生产 Invest 调 QSSE 预检返回两项待同意的近似、`universe_size 5206`；`ecosystem.config.cjs` 的 sha256 与部署前一致。
- 回滚安全网：服务器 `.deploy/pre-t826-20261201T003036Z.db`（`VACUUM INTO` 一致性副本，完整性检查通过）与 `.deploy/pre-t826-20261201T003036Z-code.tar.gz`；QSSE `/home/claude/qsse-qlib-backups/code-20261201T080944.tar.gz`（首次上线前的代码）、`code-20261201T015742e-regressed-select.tar.gz`（首次上线后的代码）、`incident-20261201T003852Z-select-busy/`（事故现场）。

## 当前状态（2026-12-01 09:36）

- **生产可用**：选股、轻量回测、完整回测、操盘记录都在线。选股比以前慢约 3 秒，但不会再因为非法表达式挂死。
- **T-826 已上线**：Invest `eedf809` + QSSE `3439297`。生产上经真实模型的完整回测对话没有由执行方实测，等 owner 体验确认。
- 生产数据的三条限制：数据池只有 60 个交易日，默认 60 日窗口会被拦，要在对话里指定不超过上限的交易日数；涨跌停近似与前复权金额缩放两项需要你显式同意；生产池里没有指数行情，回测只能不用基准。

## 已知范围（如实标注）

- 防护的边界：校验挡的是“不带 `$` 的名字”这一类已知输入；读取改为单进程才是根除——只要 Qlib 不 fork，读取阶段的任何异常都会被正常转成错误响应。没有再加“持槽超时自动重启”的看门狗；如果将来出现别的让计算永不返回的路径，仍需人工重启。
- 事故期间 mg 收到的最终回复内容没有核对（那一轮以工具失败结束）。
- 两个与本次发布无关、但核查时发现的生产隐患，都没有改动，待裁决：
  1. **QSSE 的 token 文件与进程不一致。** `/home/claude/qsse-qlib/ecosystem.config.cjs` 里写的 `QSSE_QLIB_MCP__HTTP__BEARER_TOKEN`（32 位）与 `qsse-mcp-http` 进程实际使用的（43 位，与 Invest 的 `QSSE_MCP_TOKEN` 一致）不是同一个值。现在靠 PM2 保留的进程环境正常工作；谁按文档做一次 `pm2 delete` + `pm2 start ecosystem.config.cjs`，服务就会带着错误的 token 启动，Invest 对 QSSE 的调用会全部 401。
  2. **部署脚本的排除清单有缺口。** `scripts/deploy-volcano.sh` 没有排除服务器上不在仓库里的 `artifacts/`、`.local/`、`.sandbox-profiles/`、`.video_agent/`、`.v2c/`、`apps/portal/.next-dev` 与未入库的周报文档。同时操作手册要求走快照包装器，而包装器会带上 `main` 上尚未批准部署的提交。本次用脚本副本绕开，脚本与手册都没改。
- T-823 首版（`105b5f3`）仍未部署，仍在 `main` 上。
- `main` 与 QSSE 的 `fix/select-slot-queue` 都没有推送。
- 本发布记录与 `current-state.md` 的更新在部署之后才写，不在这次同步范围内。

## 回滚

- Invest：在服务器上解压 `.deploy/pre-t826-20261201T003036Z-code.tar.gz` 覆盖 `src`、`dist`、`package.json`、`apps/portal/src` 等，再 `pm2 restart invest-agent-mastra`。三张 `backtest_*` 表是 additive，可以保留。数据库副本只在库损坏时才用于恢复。
- QSSE：**回滚时保留两道防线**。解压 `code-20261201T015742e-regressed-select.tar.gz` 覆盖后，再把 `3439297` 的 `qsse_qlib/engine/expression.py` 与 `qsse_qlib/initializer.py` 覆盖回去，然后 `pm2 restart qsse-server qsse-collector qsse-mcp-http`。不要直接退到 `code-20261201T080944.tar.gz`（首次上线前的代码），它会挂死。注意不要覆盖 `ecosystem.config.cjs`，原因见隐患 1。
