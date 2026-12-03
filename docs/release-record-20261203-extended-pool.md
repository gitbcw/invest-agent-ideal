# 发布记录：QSSE 扩展池分级存储上线（2026-12-03）

## 背景

realtime 池 60 个交易日滚动导致默认 60 日回测被 INSUFFICIENT_HISTORY 拦下；归档只存不取。
owner 裁决（2026-12-03 对话）：热窗保持 60 日，做「分级存储可被 Agent 调取」——长窗口回测
自动改用扩展池。同日下午裁决：部署、清理磁盘、cron 与提交按推荐执行。

## 发布内容

QSSE 提交 `efa3708`（分支 fix/select-slot-queue，本地提交未推送）：

- `qsse_qlib/data/extended.py`：归档 + 热池合并建扩展池 `data/qlib_data_extended`；
  价量以同花顺当前 qfq 重拉对齐（归档是采集当时的复权基准，实测 21% 股票归档后除权，
  直接拼接即错且误差隐蔽）；归档科创板 volume 股→手只修归档来源行；资金流/筹码/
  真实涨跌停标记按 symbol+date 保留（热池优先）；同花顺未覆盖行回落并在报告计数。
- `strategy_backtest/runner.py` 双池选择：仅当唯一阻断为 INSUFFICIENT_HISTORY 且扩展池
  有日历时改用扩展池做准入与快照；换池后完整检查不放行非法表达式；
  `preflight.data_pool` 标 realtime/extended，随运行记录与结果分节可读。
- `config.strategy_backtest.extended_pool`（默认 data/qlib_data_extended；目录缺失自动退回
  单热池行为）；CLI `extended build / sync / status`；`tests/test_cli.py` 冒烟。

Invest 侧零代码改动（仅 current-state 文档，提交 cbb67f4）；Agent 工具零改动。

## 发布过程（均为 2026-12-03 CST）

- 19:50 核查：三进程 online；生产 default.yaml 与 runner.py 校验和 = 本地 8a6d7b4 基线，
  差异仅本次改动。备份 `~/qsse-code-backup-20261203.tar.gz`（438K 全代码）。
- 19:51 rsync 同步（锚定 `/data/` 排除，不带 --delete，ecosystem.config.cjs 不动、token 不涉及）。
- 19:52 演练目录 `~/qsse-staging-20261203` 用生产 venv（Python 3.10）跑全量：
  241 passed / 37 skipped，与本机一致。首次 tar 演练目录时裸 `data` 排除把代码包
  `qsse_qlib/data/` 也排掉（文档已警告的坑），补拷后通过。
- 19:52:31 **发布事故**：重启后 qsse-server errored——cli.py 编辑事故把 `_cmd_info` 的
  def 与 import 并成一行（IndentationError），单元测试不 import cli 所以本地未抓到。
  19:55 修复并同步单文件重启恢复，中断约 3 分钟（晚间低峰）。已补 `tests/test_cli.py`
  导入/注册冒烟并 amend 进发布提交。**教训：QSSE 改动后必须跑一次 CLI 冒烟再重启生产。**
- 19:56 冒烟：`/health` initialized=true；mcp-http 无 token 401（鉴权正常）；
  选股 Mean($close,5) top3 正常；30 日真实回测 degraded、data_pool=realtime、
  total_return=-0.247908，与本机热池复验逐项一致（既有行为无损）。
- 19:57 磁盘清理（owner 授权）：删除 8 月遗留 quotes_history.csv.bak.202608*（约 100MB）、
  qlib_data_realtime.bak.20260804（369MB）、两份旧采集日志；保留 12-02 回填备份与
  .deploy-backup-20261202T123112Z 回滚点。磁盘余量 7.3G → 7.6G。
- 19:58 首次 `extended build`（生产后台，约 26 分钟）。
- cron 新增 `40 16 * * * … extended sync`（原 crontab 备份 /tmp/crontab.bak.20261203）。

## 验收（扩展池）

- 20:52 首次 build 完成（耗时 2616s）：扩展池 209 个交易日（2026-01-22 ~ 12-03）/ 5221 只；
  复权替换 76,116 行（1073 只）；回落 27,508 行（同花顺未取到 189 只，生产到同花顺的
  失败率高于本机实测，价格未经当前基准验证，已在 build_report.json 计数；重跑 build 可收敛）。
- 生产归档修复：build 首次失败暴露既有 bug——12-02 热池加涨跌停 4 列后，滚动裁剪把 22 列行
  追加进 18 列归档，归档成混合列数文件。已一次性规范化为 22 列（434,533 行、0 异常，
  原文件备份 data/archive/quotes_archive.csv.bak.20261203），pipeline._archive_rows 修复
  （schema 变化时统一重写）随 `3b054fb` 上线并重启；顺带修了该函数既有的 log 未定义问题。
- **21:00 生产真实 120 日回测通过**：sbr_3ddb1baba8e91ea2c9176a28，degraded、
  data_pool=extended、窗口 2026-06-09 ~ 12-02、133 笔完整交易周期、total_return=-0.644939。
  与本机同窗口结果（-0.626053）差 1.9 个百分点，差异来源即生产多出的 24,494 行回落
  （189 只未对齐股票的旧基准价）——回落影响真实存在，披露口径属实。
- 两次 ssh 小波折：一次 sed 在 ssh 引号里失效导致误跑了一笔重复 30 日（结果仍一致，无副作用）；
  一次连接被远端关闭，幂等键重试后正常。

## 回滚

- 代码：`~/qsse-code-backup-20261203.tar.gz` 解回后 `pm2 restart qsse-server qsse-collector
  qsse-mcp-http --update-env`。
- 功能级回退：删除 `data/qlib_data_extended/` 或把 `strategy_backtest.extended_pool` 置空，
  回测自动退回单热池（长窗口恢复 INSUFFICIENT_HISTORY），无需回滚代码。
- cron：移除 extended sync 行即可（备份在 /tmp/crontab.bak.20261203）。

## 遗留

- 扩展池源数据与快照随运行增长，快照保留策略仍未定（既有事项）。
- QSSE `tests/test_archive.py` 从初始提交起引用不存在的 archive_store，全量测试需
  --ignore；与本次无关，未动。
- 两仓库均为本地提交未推送。
