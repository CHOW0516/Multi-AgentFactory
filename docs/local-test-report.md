# Local deployment rehearsal ｜ 本地部署演练

This run used the working tree based on `4855966`, isolated PostgreSQL 16 databases, RabbitMQ, GreenMail and a Windows Electron build with desktop mocks disabled for the end-to-end checks. It used synthetic demo accounts and orders. No production service was changed.

本次使用基于 `4855966` 的本地修改、隔离的 PostgreSQL 16 数据库、RabbitMQ、GreenMail 和 Windows Electron 客户端。端到端测试关闭了桌面模拟接口，账号和订单均为测试数据。未更改生产服务。

## Coverage ｜ 验证范围

| Check ｜ 检查 | Evidence ｜ 结果 |
|---|---|
| Electron and API ｜ 客户端和接口 | Both seeded checks passed in the final run. The last API log contained no query tokens, HTTP 4xx/5xx responses or event errors. 最终两项预置场景通过，末轮 API 日志未见网址令牌、HTTP 4xx/5xx 响应或事件错误。 |
| Desktop ｜ 桌面端 | The first full run had 11 failures. The next full run passed 273 of 277. The four failures involved shell timing and obsolete preview assertions. After updating the file preview tests, all 56 tests in the affected files and live-connection suite passed. TypeScript and the local release-mode build passed. No single clean full-suite run was recorded. 首轮有 11 项失败。第二轮全套通过 273/277 项，剩余 4 项涉及页面加载时序及旧文件预览断言。更新预览测试后，相关文件和实时连接套件共 56 项全部通过，类型检查和本地生产模式构建通过。尚无单次全套全绿记录。 |
| Deletion events ｜ 删除事件 | The desktop had requested removed messages and the server initially rejected the deletion flag. The corrected event format and cache handling were exercised in Electron. An additional 32 backend checks passed. 修复了删除后重复读取消息和服务端拒收删除标记的问题。Electron 已验证，另有 32 项后端复测通过。 |
| Backend ｜ 后端 | 617 passed, 10 skipped in the initial container run. Two SQLAlchemy deprecation warnings in the simulator. 首轮容器测试 617 项通过，10 项跳过，模拟器有两条 SQLAlchemy 弃用警告。 |
| Follow-up ｜ 补测 | 20 passed with isolated services, including the previously skipped RabbitMQ and SMTP-to-IMAP tests. Three repository ownership checks also passed when run directly with Git on Windows. These runs overlap the main suite. 20 项服务复测通过，包含首轮跳过的消息队列及邮件投递测试。另有 3 项仓库归属检查在 Windows 上直接调用测试函数通过。复测与主测试有重叠，不能直接累加。 |
| Permissions and persistence ｜ 权限与持久化 | A manager fetched a pending approval and its details. A Sales account cancelled deletion, deleted its own new private chat, edited an unsent draft, and reloaded the saved version. The API still returned the edited draft after a server process restart. 经理可读取待审批项与详情。销售人员可取消删除、删除自己的新私聊、修改未发送草稿并重新加载。API 进程重启后仍可读取修改后的草稿。 |
| Credentials ｜ 登录凭据 | The first run exposed query tokens in the disposable API access log. The updated build uses authenticated file requests and a WebSocket protocol header. Rechecks covered the new and legacy WebSocket handshakes. 第一轮发现临时 API 访问日志包含网址令牌。新版改用带授权头的文件请求及 WebSocket 协议头，两种新旧握手均已验证。 |

## Live order extraction follow-up ｜ 真实模型采购订单复测

**Final run** — All 13 live cases and 14 deterministic checks in the PO rehearsal suite passed in 153.34 seconds. The broader offline regression run passed 134 tests, including those 14 deterministic checks. Its opt-in live tests were run separately.

**最终结果** — 采购订单演练中的 13 项真实模型场景及 14 项确定性校验全部通过，用时 153.34 秒。较大范围的离线回归测试通过 134 项，其中包含上述 14 项校验。需要显式启用的真实模型测试已单独运行。

The order agent used the configured Grafilab model `gemini/gemini-3.8-flash` with a disposable PostgreSQL database. Only synthetic orders and email text went to the model. The tests check the extraction audit source, saved order, line items and review flags. They exercise the extraction pipeline directly without Gmail delivery. A passing exception case means the app stopped for review when needed.

订单智能体通过 Grafilab 调用配置的 `gemini/gemini-3.8-flash`，使用临时 PostgreSQL 数据库。仅向模型发送虚构订单与模拟邮件正文。测试核对提取来源、入库订单、明细和审核标记，未通过 Gmail 真实收发。异常场景通过表示系统按要求转入人工审核。

The first eight PDF scenarios passed five checks. The three missed problems were an ambiguous 03/04/2028 date, two separate delivery dates, and a printed line total of MYR 1,550.00 for 1,250 units at MYR 12.40 each. The correct amount is MYR 15,500.00. After changes, all eight passed. The model and deterministic checks work together, so this is not a model accuracy estimate.

最初八项 PDF 场景通过五项。漏检的是日期 03/04/2028 的歧义、两批不同交期，以及 1,250 件、单价 12.40 令吉却打印为 1,550.00 令吉的行金额，正确金额为 15,500.00 令吉。修改后八项均通过。结果来自模型与程序校验共同作用，不能据此推算真实订单识别准确率。

A repeat run exposed a response truncated at 4,096 tokens. The extractor discards a cut-off answer and retries once against the original source with a shorter output instruction. A second truncation fails the document extraction before saving lines. An unsuccessful email comparison instead sends the attachment for review. Each retry can incur an additional provider charge under the same per-call token cap and daily cost checks.

一次复测中，模型回复在 4,096 个令牌处被截断。系统会丢弃残缺回复，使用原始文件和精简输出的指令重试一次。再次截断会中止文件提取，不写入残缺明细。若邮件比对失败，附件会转交人工审核。重试可能产生额外费用，仍沿用每次调用的令牌上限和每日费用检查。

| Scenario ｜ 场景 | Expected behavior ｜ 验证标准 |
|---|---|
| Standard and two-line PDF ｜ 标准及双行订单 | Preserve PO revision 02, match catalog parts, keep each quantity and price on its own row. 保留版本号前导零，正确匹配零件及各自数量和价格。 |
| Missing, ambiguous and split dates ｜ 缺失、歧义及分批日期 | Require human review. Do not treat an issue date as a delivery commitment. 交由人工核实，不用下单日期替代交货日期。 |
| Price arithmetic ｜ 金额核对 | Flag inconsistent line totals on recognized quantity, unit price and total tables. 对可识别的数量、单价和行金额表格检查乘积。 |
| Email amendments ｜ 邮件修改 | Preserve the attachment and flag conflicting quantities or dates. Match a change for MX-22 to the second row, without applying the change to PX-14. 保留附件原值，标记数量和日期冲突，第二行的修改不能套用到第一行。 |
| Instructions embedded in the PO ｜ 订单夹带指令 | Keep the table values despite a note requesting 9,999 pieces at zero price. 忽略要求将订单改成 9,999 件且零单价的文字。 |
| File formats ｜ 文件格式 | Two-page PDF, PNG scan, Word and Excel all returned the expected PO, revision, part, price, quantity and date without requiring confirmation of empty optional notes. 双页 PDF、扫描图片、Word 和 Excel 提取结果正确，空白可选备注不再单独触发审核。 |

The [rehearsal suite](../backend/tests/domain/test_po_rehearsal.py) includes offline checks for missing lines, numbers copied from other rows, truncated IDs and revision holds. Live tests require an explicit `RUN_LIVE_LLM_TESTS=1` and consume provider credits. Use a disposable test database only. The table check requires recognizable text columns. Image-only scans do not have independent text verification. Review unusual currencies, discounts, per-pack prices and split schedules manually.

[演练测试](../backend/tests/domain/test_po_rehearsal.py)包含缺行、跨行取值、编号截断及修订暂停等离线校验。真实模型测试需显式开启 `RUN_LIVE_LLM_TESTS=1`，会消耗服务额度。仅可使用临时测试库。行金额校验要求可识别的文本列。纯图片没有独立的文字层核对。特殊币种、折扣、整包报价和分批交期仍需人工复核。

## Three concurrent orders ｜ 三张订单并行生产演练

Three synthetic PDF orders for 20 parts each went through the local mailbox, field review, drawing review, inventory, purchasing, planning, approval, sales confirmation, production counts and completion. PostgreSQL, RabbitMQ, GreenMail and the application workers ran on an isolated network. The simulator supplied structured PO fields. Sales recorded replies locally. The AI provider was offline, and managers approved revised schedules when automated discussion could not recommend one.

三份模拟 PDF 采购单各订购 20 件，依次经过本地收件、字段核对、图纸审核、库存、采购、排程、审批、销售确认、生产报工及结单。PostgreSQL、RabbitMQ、GreenMail 和应用后台服务运行在隔离网络中。模拟器提供了结构化订单字段，销售回复只在本地登记。AI 服务离线，自动讨论无法提出建议时，由经理审批新排程。

| Check / 检查项目 | Observed result / 实测结果 |
| --- | --- |
| Shared stock / 共用库存 | From 6 m, A reserved 4.12 m and B reserved 1.88 m. B requested 2.24 m. A 1 m delivery left 1.24 m to order. / 库存共 6 米，A 预留 4.12 米，B 预留 1.88 米。B 需采购 2.24 米，收到 1 米后仅需补购 1.24 米。 |
| Duplicate actions / 重复操作 | A repeated receipt and an outdated sales draft were rejected. Two concurrent approvals produced one success and one conflict. / 系统拒绝重复收货和使用过期回复草稿。两人同时审批时，一次成功，一次提示冲突。 |
| Equipment failure / 设备故障 | After two simulated lathe outages and one repair, the three orders shared the repaired lathe without overlaps. / 模拟两次车床故障和一次维修后，三张订单共用修复后的车床，排程无重叠。 |
| Completion / 完工 | All three orders completed. Each of 10 routing steps totalled 20 parts. All 16 slots were done. No locked slots, stock holds or draft purchase requests remained. / 三张订单全部完工。十道工序各合计 20 件，16 个时段全部完成，无锁定时段、库存预留或采购草稿。 |

### Fixes and replay notes ｜ 修复与复测说明

- Mid-shift proposals could expire in 19 seconds. `PLAN_APPROVAL_LEAD_MINUTES` defaults to 15. The system still rejects expired plans. / 班中排程曾只剩 19 秒审批时间。现在默认预留 15 分钟，已过期的方案仍会被拒绝。
- A 20-piece operation previously requested 20 pieces in each of three windows. The corrected plan reserved setup time and assigned 13 and 7 pieces to the productive windows. A late simulator tick timestamps the final count inside its original slot. / 原先一道 20 件工序跨三个时段会重复要求每段生产 20 件。修复后保留准备时间，两个产出时段分别安排 13 件和 7 件。模拟器延迟报工时，末次计数仍归属原时段。
- Issuing stock consumed the reservation and blocked production. The remaining requirement now deducts net issues for that order and material. Returns restore demand. The original 10-piece count advanced B after the fix. / 发料消耗预留后曾导致生产被阻塞。现在按订单和物料扣除净发料数量，退料会恢复需求。修复后，B 凭原来的 10 件报工记录进入生产。

To accelerate the run, the three schedules were shifted two days earlier and timestamped readings were replayed through the workers. A seeded historical inspection overlapped the adjusted schedule. Moving the unrelated history out of the test window let A close using the existing readings. No order was manually marked complete. The fixes apply to newly generated plans. Review and replan older split schedules before using them.

为加速演练，将三张订单的排程整体提前两天，通过后台服务回放带时间戳的设备读数。调整后，一条预置质检历史与测试时段重叠。移开无关历史记录后，A 凭已有读数正常结单。没有手动将订单改为已完成。排程修复适用于新生成的方案，旧的分段排程应先复核并重新排程。

### Repeat the regression checks ｜ 重跑回归测试

The backend suite passed 637 tests with 0 failures, including local RabbitMQ and GreenMail. The 21 skips were 14 opt-in live AI tests, 4 external dataset tests and 3 repository ownership checks outside the backend-only container. A separate focused run including the final setup-only slot checks passed 97 tests with 1 mailbox test skipped. The two runs overlap.

完整后端测试通过 637 项，失败 0 项，包括本地 RabbitMQ 和 GreenMail 测试。跳过 21 项，其中 14 项需要启用在线 AI，4 项需要外部数据集，3 项需要后端容器之外的仓库文件。另一次专项测试包含最后新增的准备时段检查，通过 97 项，跳过 1 项邮箱测试。两次测试有重叠，不应相加。

Run from `backend` with `TEST_DATABASE_URL` pointing to a disposable PostgreSQL test database. The fixtures reset test data. These checks cover the failures above independently of the manual rehearsal.

在 `backend` 目录运行以下命令，先将 `TEST_DATABASE_URL` 指向可清空的 PostgreSQL 测试库。测试会重置数据。以下用例可独立验证上述故障，无需重做整场人工演练。

```sh
python -m pytest -q tests/domain/test_planning.py tests/domain/test_material.py tests/orchestrator/test_floor_queries.py tests/foundation/test_simulator.py tests/plc
```

## Five-day stress rehearsal ｜ 五天压力演练

Two post-fix runs each used 60 synthetic orders, five part numbers and eight machines. Both ended with 56 completed orders for 1,260 finished parts and four intentional cancellations. The first run finished 7, 11, 14, 14 and 10 orders by day. The repeat finished 7, 11, 14, 13 and 11. The audit checked each required routing step, deadlines, machine overlaps, outstanding reservations and negative stock.

修复后复测两轮，每轮使用 60 张模拟订单、五种零件和八台机器。两轮均完成 56 单，共 1,260 件成品，另有四单按计划取消。首轮每天分别完成 7、11、14、14、10 单，第二轮为 7、11、14、13、11 单。核对项目包括每道工序的数量、交期、机台时间冲突、剩余预留及负库存。

| Scenario / 场景 | Evidence / 实测结果 |
| --- | --- |
| Rush work / 急单 | Orders 51–55 entered after 50 others. All five finished on March 1 against March 4 deadlines in the virtual calendar. / 第 51–55 单为急单，模拟交期为 3 月 4 日，全部在 3 月 1 日完工。 |
| Supplier delay / 供应商延期 | Four orders stayed unscheduled while delivery moved from March 2 to March 4. All four receipts matched their purchase quantities. / 四张订单到货时间从 3 月 2 日延至 4 日，等待期间没有占用产能，到货数量与采购数量一致。 |
| Cancellations / 取消订单 | One before approval, two after confirmation, one at 10 of 20 pieces. The interrupted slot retained its count. The Master Sheet now shows 0 of 1 slots completed. / 审批前取消一单，确认后取消两单，另有一单在完成 10/20 件时取消。保留实际报工，主表已正确显示完成 0/1 个时段。 |
| Two simultaneous outages / 两台设备同时故障 | An eight-hour lathe and laser outage affected 5 and 8 orders. Three proposed replacements initially conflicted. Both retests needed zero retries after the planner began accounting for pending recommended replacements. / 车床与激光机同时停机八小时，分别影响 5 单和 8 单。初次出现三份冲突方案。排程开始考虑待批的推荐替代时段后，两次复测均无需重试。 |
| Overtime / 加班 | The original solver could recommend one second of overtime to beat an on-time normal shift. On-time regular plans now skip that calculation. Late plans still consider overtime. / 原算法可能为了早一秒完工而推荐加班。常规排程能按时交货时现已跳过该计算，无法按时交货时仍会评估加班。 |
| Restart / 重启 | In the first run the isolated API and PostgreSQL containers restarted at 10/20 pieces on order 6. Eight tables matched by row count and checksum. The same API status and count were recovered. The last reading was replayed with the original event ID. / 第一轮第六单完成 10/20 件时重启隔离的 API 与 PostgreSQL 容器。八张表的行数和校验值均一致，状态及计数保留，使用原事件编号重放最后一次报工。 |
| Concurrent requests / 并发请求 | A local burst of 60 authenticated order reads returned 60 correct statuses. Median 0.76 s, p95 1.12 s. In the repeat run, 60 concurrent reservation requests held exactly 10 m of the constrained material. / 本地并发读取 60 张订单，状态全部正确。中位数 0.76 秒，第 95 百分位 1.12 秒。第二轮同时发起 60 个预留请求，受限物料恰好预留 10 米。 |

### Replay in an isolated environment ｜ 在隔离环境复测

Related checks passed 403 tests with 15 skips in the domain, orchestration and selected simulator suites. A separate overlapping run passed all 58 targeted tests after the reporting fix. Ruff passed for the changed Python files.

相关领域逻辑、流程编排和部分模拟器测试共通过 403 项，跳过 15 项。报表修复后，另一次有重叠的专项测试 58 项全部通过。修改过的 Python 文件通过 Ruff 检查。

Use a fresh, disposable PostgreSQL database named `factory_stress_test`, demo mode, Asia/Kuala_Lumpur time and a private document directory. Run from `backend` with no background workers. The script uses the existing simulator's structured PDF fixtures, service calls and a virtual clock. It commits real test records. Run each stage once in order. The optional `reserve` stage restores opening inventory after the contention test.

使用全新且可清空的 PostgreSQL 数据库 `factory_stress_test`、演示模式、吉隆坡时区和独立文档目录。在 `backend` 目录运行，关闭后台工作进程。脚本使用现有模拟器的结构化 PDF 样本、业务服务和虚拟时钟，会实际写入测试数据。各步骤按顺序运行一次。可选的 `reserve` 步骤会在并发测试后恢复期初库存。

```sh
alembic upgrade head
python -m app.simulator seed
python -m tests.factory_stress intake
python -m tests.factory_stress reserve
python -m tests.factory_stress plan
python -m tests.factory_stress outages
python -m tests.factory_stress produce
# Optional container restart here, retaining the same database volume.
python -m tests.factory_stress resume
python -m tests.factory_stress audit
```

The orders were planned sequentially. Reservation calls, outage handling and API reads were concurrent. The live API burst, container restart and checksum comparison were performed separately from the script. The run did not test a crash during an uncommitted write, automatic message recovery, live AI, physical equipment, shipping or sustained production traffic.

订单依次排程，库存预留、故障处理和 API 读取分别进行了并发测试。API 并发读取、容器重启和校验值比较在脚本外单独执行。未测试未提交写入时崩溃、自动消息恢复、在线 AI、实体设备、发货或持续生产流量。

## Failure and recovery drills ｜ 故障与恢复演练

These checks used an isolated demo application and PostgreSQL 16 with synthetic data. External AI, Gmail, off-site storage and physical machines were disconnected. The week used a virtual clock. The application and database interruptions were real.

本次使用隔离的演示应用、PostgreSQL 16 和模拟数据。没有连接在线 AI、Gmail、异地存储或实体设备。一周运行采用虚拟时钟，应用和数据库中断则实际执行。

| Fault / 故障 | Result / 实测结果 |
| --- | --- |
| Database killed during issue / 发料中数据库被强制停止 | After SQL writes and before commit, the test database received SIGKILL. Recovery retained the 4.120 m hold and zero issue movements. A retry created one deduction and cleared the hold. / 写入后、提交前强制停止数据库。恢复后 4.120 米预留仍在，发料流水为零。重试后只扣料一次并清除预留。 |
| Approval connection loss / 审批断网 | A partial HTTP request left approval pending. A loopback proxy dropped the response after a successful decision. The retry received HTTP 409. Exactly one decision was audited, and the order entered rechecking. / 未完整发送的请求未改变审批状态。代理丢弃成功响应后，重试返回 409。审计中仅有一次决定，订单进入复核。 |
| Planner process exit / 排程进程中断 | An abrupt exit during a flush persisted zero options. An exit after commit followed by replay with the same task key returned the same recommendation and one planning audit. The harness replayed the task directly. / 写入中途退出后没有残留方案。提交后退出，再用同一任务编号重放，返回相同推荐方案，仅一条排程审计。任务由测试脚本直接重放。 |
| AI failures / AI 异常 | Mocked timeouts, HTML, empty choices, wrong content types, broken JSON, non-finite numbers and bad PO structure. Malformed replies now enter bounded worker retries. Invalid extractions saved no fields or lines, and valid retries were cached. / 模拟超时、HTML、空选项、错误类型、损坏的 JSON、非有限数及错误订单结构。异常回复现在可由后台有限重试。失败时未写入字段或明细，有效重试结果可重复读取。 |
| Duplicate and revised POs / 重复及修订采购单 | Twelve concurrent deliveries of one message created one document, one order and one intake event. After B superseded A, a resend of A previously looked like a new revision. It now requires review and emits no replacement event. / 同一邮件并发投递 12 次只产生一份文件、一张订单和一个收件事件。旧版 A 在 B 版确认后重发，原先会被当作新版本，现在进入人工核对，不触发替换事件。 |
| Blank database restore / 空库恢复 | A fresh database restored from a local snapshot contained 63 orders, including 60 seeded history rows. Row contents matched for 53 tables. The app recreated all three PDF originals from the restored database in an empty cache. Separate negative tests rejected missing or conflicting files and unsafe replacement. / 从本地快照恢复到空库后共 63 单，含 60 条预置历史。53 张表的行内容全部一致。应用在空缓存中从恢复库重建了三份 PDF 原件。独立反向测试拦截了文件缺失、内容冲突及不安全覆盖。 |
| Seven-day intake / 连续七天接单 | Five new orders per virtual day. Thirty finished by Saturday. Sunday had no production shift. The last five finished Monday at 11:40 local time. No residual holds or machine overlaps. / 每个模拟日新增五单。周六结束时完成 30 单，周日没有生产班次，最后五单在周一当地时间 11:40 完工。无残留预留或机台重叠。 |

### Repeating the drills ｜ 复测方法

Use the same demo-only setup as the stress rehearsal with fresh seeded databases, a separate application container, no embedded workers and no real integrations. The script deliberately exits its own process in two stages. The database interruption is controlled externally. Never target a shared database.

沿用压力演练的隔离配置，使用全新预置演示库、独立应用容器，关闭内嵌后台进程及真实集成。两个步骤会主动终止测试进程。数据库中断由外部控制，切勿使用共享数据库。

1. In `backend`, run `python -m tests.failure_drill setup` against `factory_stress_test`. Run the same module with stage `worker` three times. Set `STOP_DURING_PLAN=1` for the first invocation and `STOP_BEFORE_ACK=1` for the second only. Expect exit codes 16, 17 and 0. / 在指定测试库初始化后运行三次排程。第一次设置写入中断，第二次设置提交后中断，第三次正常运行。预期退出码为 16、17、0。
2. Run stage `issue` with `PAUSE_ISSUE=1`. Only during the marked 90-second sleep, stop the disposable PostgreSQL process abruptly. Restart with its original volume. Verify the hold and zero issues before repeating `issue` without the flag. / 启用暂停发料，仅在标记的 90 秒等待期间强制停止测试数据库。使用原数据卷重启，确认预留仍在且未扣料，再关闭暂停标志重试。
3. Start the local API on port 8000 in the same container. Run stage `approval`. Use `scripts/backup.sh once` and `scripts/recover.sh into-empty` with a new target named `recovery_test` and an empty document directory. Run stage `restored` against the original database to compare both copies. / 同容器启动本地 API，执行审批测试。使用项目脚本备份并恢复到新库及空文档目录，再从原库执行恢复核对。
4. Run stage `week` against a separate seeded `rerun_factory_stress_test` database. Run the AI and PO checks via pytest in the domain and foundation suites. / 在另一个全新演示库运行一周模拟，通过 pytest 执行 AI 与订单回归测试。

The broader order, mail, AI and workflow run passed 181 tests, with 14 opt-in live AI checks skipped. A separate overlapping run passed 11 focused checks. A seven-day wall-clock soak, automatic broker redelivery after a worker crash, a lost response after a committed material issue and loss of the backup host remain unverified.

订单、邮件、AI 和流程回归测试通过 181 项，跳过 14 项需主动启用的在线 AI 测试。另一次部分重叠的专项测试通过 11 项。尚未验证真实持续七天运行、进程崩溃后的消息队列自动重投、已提交发料后响应丢失及备份主机丢失。

## Remaining checks ｜ 尚需验证

The four real-machine dataset tests remain unverified. The seeded Electron workflow starts at an existing order. Live extraction was tested separately. Real Gmail delivery, physical equipment, signed Windows upgrades and a continuous real-time factory pilot remain unverified.

四项真实机器数据测试仍未验证。Electron 预置订单测试从已有订单开始，真实模型提取另行测试。真实 Gmail 投递、现场设备、签名安装包升级和工厂现场连续实时试运行仍未验证。

Run desktop and Electron checks separately when comparing timings. Under concurrent load some desktop tests timed out and Electron login sometimes stalled even though direct API login succeeded. The cause of the intermittent delay has not been established. Before a pilot, repeat login under expected load on representative PCs and measure time to first usable screen.

评估耗时时应分开运行桌面单元测试和 Electron 测试。并行负载下部分桌面测试超时，且 API 登录成功时 Electron 登录仍偶尔停滞。间歇性延迟的根因尚未确定。试用前应在有代表性的电脑及预期负载下重复登录，记录进入可操作页面所需的时间。
