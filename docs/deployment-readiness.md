# Factory Commit | Deployment review and delivery plan ｜ 部署风险评估与改进计划

Reviewed local main at 4855966. This is a code and desktop test review. The hosted installation, real deliveries, physical machines and operator behavior were not tested. The interface proposal is a hypothesis to validate with operators. Priorities reflect potential harm and the demo path, not measured incident frequency.

本次检查的是本地代码版本 4855966 和桌面端自动化测试。没有连接真实工厂、生产服务器或客户邮箱。下文的风险按可能造成的损失和对比赛的影响排序。实际发生频率还不清楚，界面方案也需要让一线员工试用。

**Decision** — Keep customer commitments and production changes in simulation. Demonstrate one complete decision using synthetic data and a captured outbox. Move to read-only shadow use after the production gates below. Target a single factory first.

**建议先用模拟数据参赛，暂缓正式上线。** 比赛时让系统把邮件送进测试收件箱，避免误发给客户。满足上线条件后，先在一家工厂只读试用，让系统提出建议，由员工继续按原流程操作并对比结果。下文的 PO 指客户采购订单，P0 指正式使用前必须解决的问题，P1 指影响比赛演示或首轮试用的重要问题。验收测试就是用具体场景确认问题是否已经解决。

### Local fixes after the review ｜ 评估后的本地修复

The tables below describe the original findings. Local changes now protect order replies against stale approvals, keep ambiguous Gmail sends on hold, reconcile late confirmations, and check field changes in both desktop and Ping reviews. Container startup separates demo seeding from production administrator setup. Existing data is unchanged. The backend and desktop must be [released together](google-mail.md#order-reply-and-field-review-rollout).

下表记录最初发现的问题。本地代码已加入邮件审核校验、待确认邮件防重发、延迟回执同步，以及桌面端和 Ping 的订单字段复核。生产环境首次启动与演示数据导入已分开。没有改动线上数据。**后端与桌面端要配套发布**，旧版桌面端无法完成部分审批。

The [recovery drill](RUNBOOK.md) restored a synthetic factory without its original container. Checksums matched across 53 application tables, including 74 orders and 14 source documents. The API now exposes separate liveness and readiness probes. A local broker test detected consumer loss and reconnection. Live off-site backups, real Gmail, full Electron workflows and actual factory trials remain unverified.

已在隔离环境恢复模拟工厂数据。即使原容器已移除，53 张应用数据表的校验结果也全部一致，包括 74 张订单和 14 份原始文件。消息队列测试能检测到消费者断开和重连。线上异地备份、真实 Gmail、完整桌面流程和实际工厂使用情况仍需验证。本轮没有改版界面。

**Mailbox follow-up.** Search and order links now query whole conversations on the server. The regression fixture places the target behind 501 newer threads. Unfiltered browsing still shows the latest 500 conversations. Only confirmed sends count as sent. Unconfirmed delivery has its own API flag. The remaining table entries below describe the original review.

**邮箱修复。** 搜索和订单链接现在可以查询较早的完整会话，测试覆盖了前面已有 501 个更新会话的情况。未输入搜索条件时默认仍显示最近 500 个会话。只有确认发出的邮件计入已发送数量，后台单独标记投递结果未知的邮件。下表保留初次评估时发现的问题。

### Follow-up implementation ｜ 后续修复

| Area ｜ 范围 | Local behavior ｜ 本地行为 | Pilot check ｜ 试用前检查 |
|---|---|---|
| Ping | Delete one private chat or clear the current account and role’s private history after confirmation. PO chats, business records and approvals stay. Active turns block deletion. <br>确认后可删除单条私聊或清空当前账号及角色的全部私聊，包含筛选隐藏的私聊。Ping 正在处理时会阻止删除。订单聊天、业务记录和审批保留。 | Earlier backups can still contain deleted chats. Agree on retention before real use. <br>旧备份中可能仍有聊天内容，试用前需确定保留期。 |
| Replies ｜ 邮件 | Edit opening and closing, then save a new draft and review it separately before sending. The order facts paragraph stays fixed. <br>可编辑订单回复的开场白和结尾，保存新版后另行审批发送。系统生成的订单事实段固定。 | Humans must check that free text agrees with the order. Delay notices and Ping email proposals retain their templates. <br>人工核对自由文字与订单是否一致。延期通知和 Ping 邮件提案仍沿用固定模板。 |
| Orders ｜ 订单 | Search on the server. Render the first 200 rows before fetching up to three remaining pages concurrently. Counts wait for completion. <br>服务端搜索，首批最多显示 200 笔，后台同时最多加载三页，全部载入后才显示统计。 | A 10,000-order synthetic data test checks page boundaries with new intake. The desktop still eventually loads all matches. Measure real latency and memory separately. <br>一万笔模拟订单测试验证新增订单时的翻页边界。桌面端最终仍会加载全部匹配项，实际延迟和内存占用需另测。 |
| Approvals ｜ 审批 | An approval-only account can open the waiting list without Orders access. Price access is required for review details. Superseded approvals are blocked. <br>只有审批权限的账号可查看待办，无需开放整个订单列表。审批详情仍需价格权限，过期审批会被拦截。 | Verify custom department grants on the pilot server. <br>试用服务器需逐部门核对实际授权。 |
| Releases ｜ 发布 | OCI deployment waits for backend pytest. Windows packaging runs desktop tests and build. [Release setup](RUNBOOK.md#desktop-release) <br>OCI 部署前运行后端测试，Windows 打包前运行桌面测试及构建。 | Run a signed installer upgrade and rollback on a test PC. Remote backup setup remains deferred. <br>需在测试电脑验证签名安装包升级及回退。异地备份配置暂缓。 |

## Fix before trusting a customer commitment ｜ 一、向客户承诺交期前必须解决的五个问题

| Priority and owner<br>优先级与负责人 | Evidence and consequence<br>问题及影响 | Change and release test<br>改进与验收方法 |
|---|---|---|
| P0 · Mail<br>P0 · 邮件服务 | [Reconciliation](../backend/app/mail/outbound.py#L322) updates outbound rows and proposals. The order transition lives in the [interactive send handler](../backend/app/api/orders.py#L756). A late Gmail confirmation can leave the customer reply in draft. After ten minutes without a match, reconciliation marks it failed. The [deduplication query](../backend/app/mail/outbound.py#L150) excludes failures, allowing a subsequent manual attempt even when receipt is uncertain.<br>**客户可能收到两封相同邮件。** Gmail 已经收信，但应用没收到回执。稍后即使查到已发送，订单仍可能显示草稿。超过十分钟没查到时，系统又会把它当成失败，允许人工重发。 | Persist a direct relation to the customer message. Use one idempotent finalizer for immediate and delayed confirmation. Keep unresolved sends on hold until verified. Simulate Gmail accepting then losing the response, restart the worker, miss the first several searches and find the message later. Require one external send, one order transition and consistent history without a second click.<br>把每次发送与对应的订单回复直接关联。确认结果前暂停重发。测试时模拟回执丢失、服务重启、多次查询后才找到邮件。最终客户只收到一封，订单也应自动更新一次。 |
| P0 · Order review<br>P0 · 订单审核 | The [client](../desktop/src/pages/order-detail/OrderDetailPage.tsx#L65) saves extracted corrections and confirms in separate calls. [Corrections commit](../backend/app/api/orders.py#L375) before confirmation rereads current fields. A second reviewer can replace a value between calls.<br>**两个人可能确认了不同的数量。** 系统分两步保存和确认。甲填了 40 件，乙在甲确认前改成 400 件，甲可能无意中确认了乙的修改。 | Submit reviewed field versions and corrections together under an order lock. Reconcile and stage the event in that transaction. Apply the same version check to Ping. With two reviewers entering 40 and 400, one wins and the other sees a diff. No unreviewed quantity reaches planning.<br>保存和确认时一起核对版本，Ping 也要遵守同一规则。两人同时操作时，只允许一人成功，另一人必须看到差异并重新审核。 |
| P0 · Release engineering<br>P0 · 发布部署 | [Container startup](../deploy/render/start.sh#L18) uses zero users as a signal to run demo scenarios. [Seed](../backend/app/simulator/seed.py#L187) creates department users with the initial admin password. The startup check also treats a failed query like a nonempty database.<br>**正式环境可能自动出现演示账号和虚拟订单。** 启动脚本发现用户数为零就导入演示数据，多个部门账号还共用初始管理员密码。查询失败也可能被误判为已有数据。 | Require explicit demo mode and opt-in for scenarios. Bootstrap only the intended administrator on a clean production installation. Fail startup on a failed check. Test empty, populated and unavailable databases separately. Inventory existing installations before changing accounts or records.<br>只有明确选择演示模式并同意导入时才创建样例。分别测试空库、已有数据、数据库不可用三种情况。正式空库只创建指定管理员，查询失败就停止启动。已有数据先盘点再处理。 |
| P0 · Operations<br>P0 · 运维 | [Image defaults](../deploy/render/Dockerfile#L7) put documents and backups under /tmp. Persistence depends on runtime overrides, mounts and recovery sources. Actual infrastructure is unverified.<br>**换服务器或重建容器后，文件和备份可能丢失。** 默认目录是临时目录，实际是否有持久存储还需核实。 | Verify durable storage for originals and independent backup copies. Replace the container, restore into an isolated environment and compare document checksums, order links, reservations and audit entries. Agree recovery time and maximum data loss with the factory before pilot.<br>原件持久保存，备份另存一处。重建容器后，在独立环境恢复并核对文件内容、订单关联、库存预留及操作记录。和工厂约定最多能停机多久、能接受丢失多久的数据。 |
| P0 · Mail and desktop<br>P0 · 邮件与桌面端 | [Send approval](../backend/app/api/orders.py#L749) accepts a missing approval payload. The normal client supplies ID and recipient, but no content revision. [Manual marking](../backend/app/api/orders.py#L732) uses the latest draft regardless of which was viewed.<br>**审核的是旧稿，实际操作的可能是新稿。** 目前发送接口允许省略审核信息，正常界面也没有核对正文版本。手动标记已发送时会选最新草稿。 | Require the exact reviewed draft ID and revision for both paths. Reject a stale or missing review before changing state. Test opening A, generating B elsewhere, then confirming A. Show B for fresh review.<br>无论真正发送还是手动标记，都要核对草稿编号和版本。打开 A 稿后，让同事生成 B 稿，再确认 A。系统应拦截并要求重新查看 B。 |

## Fix for the demonstration and first pilot ｜ 二、比赛演示和首轮试用前应改进的六个问题

| Priority<br>优先级 | Finding<br>用户会遇到什么问题 | Acceptance test<br>怎样才算修好 |
|---|---|---|
| P1<br>P1 | [Mailbox summary](../backend/app/api/mailbox.py#L85) counts every outbound row as sent, including drafts, and any historical failed or unknown attempt flags the thread. [Detail](../desktop/src/pages/mailbox/MailboxPage.tsx#L360) falls through to “Sending…” for drafts and approved items.<br>**发件状态容易误导人。** 草稿也会计入已发数量，详情可能显示正在发送。未确认的邮件可能显示发送失败，旧的失败记录也可能让警告一直存在。 | Render draft, approved, sending, unconfirmed, failed and sent separately. Count confirmed sends only. A failed attempt followed by success clears the active warning while retaining history.<br>分别显示草稿、已批准、发送中、待确认、失败和已发送。只统计已确认的发送。重试成功后清除当前警告，保留历史记录。 |
| P1<br>P1 | [Mailbox API](../backend/app/api/mailbox.py#L56) cuts inbound and outbound records at 500 each before grouping. [Search and order links](../desktop/src/pages/mailbox/MailboxPage.tsx#L139) inspect that batch and drop the order parameter on a miss.<br>**旧邮件可能搜不到。** 系统先各取最近 500 条收件和发件记录，再整理会话。通过订单打开旧邮件时，可能找不到对应内容。 | Group before paging, search server-side and resolve an order directly. Open the oldest of 501 unrelated threads and a thread spanning the cutoff. Show a clear missing or unavailable state.<br>服务器先整理会话再分页，并支持按订单直接查找。准备 501 个不同会话，确认最早的会话和跨越截断位置的长会话都能完整打开。 |
| P1<br>P1 | [Orders](../desktop/src/pages/orders/OrdersPage.tsx#L101) awaits every result page serially before rendering. One later failure can prevent the first page appearing.<br>**订单越多，等待可能越久。** 页面要按顺序下载所有页才显示结果，后面某页失败可能连第一页也看不到。 | Serve filtered pages and totals from one consistent query with stable ordering. Test 10,000 orders, slow page two and a concurrent new PO. First page remains usable, counts match and no order disappears.<br>先显示第一页，筛选和统计交给服务器。用一万张订单测试，故意拖慢第二页，同时新增订单。第一页应保持可用，总数正确且没有遗漏。 |
| P1<br>P1 | [Approvals](../desktop/src/pages/approvals/ApprovalsPage.tsx#L22) redirects ordinary visits to Orders while Ping proposals use a different view. An approvals-only role without orders or proposals sees “Nothing is waiting for you.”<br>**经理可能漏掉审批。** 订单审批和 Ping 提案分散在不同入口，某些自定义权限组合甚至可能显示没有待办。 | Provide one permission-aware queue with deep links and accurate counts. Test manager, sales, planner and a custom approvals-only department with pending work. Distinguish unavailable, unauthorized and empty.<br>合并到一个按权限显示的待办列表。分别用经理、销售、计划员和仅有审批权的账号测试。明确区分没有任务、没有权限和加载失败。 |
| P1<br>P1 | [Health](../backend/app/api/auth.py#L62) checks a SQL query and returns a degraded body on database failure with normal HTTP success. It cannot establish that agents are consuming events.<br>**系统看起来正常，后台却可能已停止处理订单。** 当前检查主要看数据库能否响应，不能证明各个智能体都在工作。 | Separate liveness from readiness. Return non-success on required dependency failure. Monitor oldest unprocessed event, worker heartbeat, last mailbox sync and PLC data age. Disconnect each dependency independently and verify affected actions and recovery.<br>分别显示服务是否运行、能否接单。监控排队时长、后台任务心跳、邮箱同步和设备数据更新时间。逐项断开再恢复，检查警告和相关操作能否正确恢复。 |
| P1<br>P1 | The [backend deployment](../.github/workflows/deploy-oci.yml) and [desktop release](../.github/workflows/desktop-release.yml) workflows do not run the full regression suite. [Test setup](../backend/tests/conftest.py#L55) force-drops its configured database.<br>**新版本可能未经完整测试就发布。** 另一个风险是后台测试会删除并重建指定数据库。 | Require passing CI before deploy or packaging. Provision a disposable database with an environment guard and restricted owner. Run migrations, pytest, typecheck, Vitest, production build and Electron flows. Smoke-test the deployed revision and rehearse rollback with the previous desktop client.<br>使用只能访问独立临时库的测试账号。发布前自动检查数据库升级、后台功能、桌面功能、打包和完整操作流程。上线后核对版本，并演练如何退回上一版。 |

## One workflow for the operator ｜ 三、让一线员工顺着工作流程操作

![My Work concept with sample data ｜ 我的工作界面概念图，使用模拟数据](my-work-concept.png)

Design around “Can we promise this order, and who needs to act next?” Start on **My work** for sales and managers. Keep a selectable floor-first view for shift staff. Use the existing order and proposal routes so saved links continue to work.

主页应先回答两个问题——这个订单能不能按时交付？下一步该谁处理？销售和经理登录后先看“我的工作”，车间人员可以默认打开生产现场。保留现有订单链接，方便继续使用收藏和历史消息。

| Surface<br>界面区域 | Proposed interaction<br>建议的操作方式 |
|---|---|
| Navigation<br>导航 | My work, Orders, Production, Materials and Mail. Put Schedule and Floor inside Production. Keep reports, simulation and the agent map accessible as secondary tools. Open Ping in context with the current PO visible.<br>主菜单保留“我的工作、订单、生产、物料、邮件”。排程和车间放在生产下，报表、模拟和智能体关系图放在次级入口。打开 Ping 时仍能看见当前订单。 |
| My work<br>我的工作 | Sort by customer deadline and blocking severity. Each row shows PO, customer, exception, owner, due time and next action. Filter by Mine, Team and Overdue. Preserve scroll, filters and selection when returning.<br>按交期和问题紧急程度排序。每行展示订单号、客户、卡住的原因、负责人、截止时间和下一步。支持筛选我的、团队的和已逾期的任务，返回列表时保留原位置。 |
| Order<br>订单详情 | A persistent header shows revision, requested date, feasible date, time zone and decision owner. Use a short stage list for Intake → Materials → Plan → Reply. Show the current blocker, supporting evidence and one primary action. Keep completed stages and technical logs collapsed.<br>顶部固定显示订单版本、客户要求日期、预计可交日期、时区和负责人。按接单、物料、排程、回复四步展示进度。突出当前问题、依据和一个主要操作，已完成步骤和技术日志默认收起。 |
| Decision<br>审批 | Compare current and proposed finish, affected orders, overtime and shortages side by side. Link each claim to its source and timestamp. Require a fresh review if availability changed. Explain in plain language what approval will change.<br>把原方案与新方案并排展示，比较完工日期、受影响订单、加班和缺料情况。显示依据和更新时间。审批前讲清楚会改变什么，数据变化后必须重新审核。 |
| Recovery<br>异常恢复 | Keep unsaved work through reconnects. Show last successful sync at the affected panel. Disable decisions relying on stale inputs until revalidated. Provide a retry for reads and a status lookup for uncertain writes.<br>断网时保留未保存内容，显示最后同步时间。数据过期时暂停相关审批。读取失败可以重试，发送结果不明时先查状态，避免重复操作。 |

Use a consistent spacing scale, aligned numbers with units, readable table density and restrained status colors paired with text and icons. Keep keyboard focus visible and return it after dialogs. Check 1366×768, high display scaling, long translated labels and keyboard-only operation. Give Ping a docked or hidden mode so it never obscures controls. Validate these choices with five first-time users using the same tasks before and after the redesign. Proposed target is four completing intake through reply unaided, zero wrong commitments and a lower median task time.

**界面是否好用，要靠试用验证。** 统一间距、数字对齐和单位，状态同时用文字、图标和颜色表达。检查小屏幕、放大显示、较长的翻译文字和纯键盘操作。Ping 可以停靠或隐藏。建议让 5 位新用户在改版前后完成相同任务，目标是至少 4 人无需指导即可从接单走到回复，无人承诺错误交期，完成时间的中位数也要缩短。

## Editable communication ｜ 四、怎样让邮件和聊天记录可以修改

### Customer reply editor ｜ 4.1 编辑客户回复邮件

The three review surfaces are [Order detail](../desktop/src/pages/order-detail/OrderDetailPage.tsx#L218), [Delay notice](../desktop/src/pages/order-detail/DelayEmail.tsx#L22) and [Ping proposals](../desktop/src/pages/approvals/ChatProposals.tsx#L145). They display fixed text. [Outbound validation](../backend/app/mail/outbound.py#L232) compares the body to generated text. Simply adding a text box would cause legitimate edits to fail.

订单详情、延期通知和 Ping 提案目前都显示固定文字。后台还会检查邮件是否符合系统生成的内容。只在界面增加输入框，用户改完后仍可能发不出去。

1. Share one composer across those surfaces and link to it from Mail. Show the verified recipient, thread, PO revision, attachments, editable wording, Save draft, Reset and Review. Keep the original subject for threaded mail. Show saved, saving, unsaved and conflict states. Preserve the user's text when saving fails.<br>**共用一个编辑器。** 从三个入口和邮箱打开同一份草稿，显示已核实的收件人、原邮件、订单版本和附件。提供保存、恢复原稿和预览。回复原邮件时保留主题。保存失败时保留输入，并明确显示是否已保存。
2. Store immutable draft revisions with parent ID, author, timestamp, order version and approved commercial facts. Allow an authorized drafter to change the greeting, explanation and closing. Render quantities, dates, prices and terms from reviewed fields. Route changes to commitments through plan review. Flag contradictory free text for human review. Preserve recipient, document ownership and size checks.<br>**区分措辞和商业承诺。** 允许改问候语、解释和结尾。数量、日期、价格和条款取自已审核的订单。比如把“周五交货”改成“周三交货”，必须重新评估排程。自由文字与订单矛盾时提示人工复核。保留每版内容、作者和时间，继续检查收件人及附件。
3. Save against an expected revision. On conflict show both drafts and offer a merge. Any edit invalidates the previous approval. Bind Send to the final preview, recipient, attachments and revision. Use one delivery record per approved revision across entry points. Block editing while delivery is uncertain and offer a new follow-up after delivery.<br>**避免覆盖同事的修改。** 两人同时改稿时显示两个版本，让用户合并。修改后原批准失效。发送前确认最终内容、收件人和附件。同一版本从不同入口点击也只能发一次。发送结果未确认时锁定，发出后可另写跟进邮件。
4. Verify that an edit survives restart, a saved draft sends nothing, a user with draft-only rights cannot send, an old approval cannot send new wording and a repeated click sends once. Compare captured MIME content with the preview, including Unicode, line breaks and attachments.<br>**验收方法。** 重启后修改仍在，保存草稿不会发信，只有起草权的人不能发送，旧审批不能发送新稿，连续点击只发一封。核对测试邮箱实际收到的中文、换行和附件是否与预览一致。

### Delete Ping history ｜ 4.2 删除 Ping 聊天记录

**First release — delete private conversations.** The current [thread API](../backend/app/api/chat_threads.py) lists and reads conversations. I found no action for deleting a conversation. The following describes proposed behavior.

**首版优先实现删除私人聊天。** 目前检查到的界面和接口没有删除整段对话的入口。以下是建议的功能设计。

1. **Delete one chat.** In Ping history, choose ⋯ → Delete conversation. Confirm with the conversation title and a clear warning that it cannot be restored. Cancel leaves everything unchanged.<br>**删除单个对话。** 在 Ping 历史列表中选择「⋯ → 删除对话」。确认框显示对话标题并提示删除后无法恢复。点取消则保留原记录。
2. **Clear all private chats.** In Ping settings, show the count and ask for separate confirmation. Only include private chats owned by the signed-in user. Enforce ownership on the server.<br>**清空全部私人聊天。** 在 Ping 设置里显示将删除的对话数量，单独确认后执行。服务器核对身份，只允许清空自己的私人聊天。
3. **Shared orders.** Offer “Hide for me” separately. Explain that teammates can still see the conversation. Deleting chat does not reverse a reservation, recall an email or cancel a pending approval. Keep approval records accessible through the order or work queue.<br>**共享订单对话。** 建议单独提供「仅对我隐藏」，明确说明同事仍能查看。删除聊天不会撤销库存预留、收回邮件或取消待审批事项。订单和待办列表仍能查看审批记录。
4. **Verify deletion.** Remove private messages and summaries from active storage, search, future Ping context and both chat views. Explain any retained backup or audit data before confirmation. Test restart, another signed-in device, a late AI reply and a failed delete request. Never show success on failure or let a late reply recreate a deleted chat.<br>**怎样确认删除成功。** 删除后，私人消息和摘要应从在线数据库、搜索、Ping 后续回答的上下文、浮窗和完整聊天页中移除。如备份或审计记录仍有保留，确认前说明范围和期限。重启、换设备或收到迟来的 AI 回复都不应让记录重新出现。删除失败时明确提示并允许重试。

**Optional later work** includes editing prompts, regenerating answers and branching conversations. None is needed to ship deletion.

**后续可选功能**包括修改提问、重新生成回答和创建对话分支。删除聊天可以独立上线。

## Real-world rehearsal ｜ 五、用十个真实业务场景做演练

Use a disposable workspace, synthetic POs, a simulated PLC and a mail capture service. Record the order ID, event sequence, before and after quantities, final schedule, captured mail and time to recover for each run. Existing [Electron scenarios](../e2e) cover order approval, counteroffer, breakdown and agent-map activity. Extend those tests with the following cases.

使用独立测试环境、虚拟订单、模拟设备控制器（PLC）和只接收测试邮件的服务。每次记录订单号、操作顺序、前后数量、最终排程、实际收到的邮件和恢复时间，方便定位问题。

| Scenario<br>测试情景 | Required result<br>预期结果 |
|---|---|
| Same PO arrives twice, then revision B reduces quantity<br>重复收到同一张订单，客户随后又减少数量 | One active revision, released excess reservations, superseded plan and reply clearly blocked<br>只保留一个有效版本，释放多占的库存，旧排程和旧回复不能再用。 |
| Unreadable scan, unknown part or conflicting units<br>扫描件模糊、零件不明或单位冲突 | Show the source and uncertain field. Request review before any promise<br>标出原文和不确定的字段，请人工核实后再承诺交期。 |
| Two orders compete for the last lot<br>两张订单同时争用最后一批物料 | Total reservations never exceed available stock. Losing order shows shortage and owner<br>总预留量不能超过可用库存。缺料订单要显示缺多少、由谁处理。 |
| Machine breaks during approval, then telemetry freezes<br>审批时机器故障，随后设备数据停止更新 | Stale plan cannot be committed. Show last observation, impacted orders and a feasible alternative or explicit infeasibility<br>阻止批准旧方案，显示最后收到数据的时间、受影响订单和可行替代方案。没有可行方案时要明确说明。 |
| Rush job crosses midnight, shift break and maintenance<br>急单跨过午夜、休息和维修时段 | No machine overlap or work in blocked intervals. Local dates match in plan, order and reply<br>同一机器的任务不能重叠，也不能排进停工时间。排程、订单和客户邮件中的当地日期一致。 |
| Worker restarts after committing but before acknowledging an event<br>后台任务已写入结果，还没确认完成就重启 | Redelivery creates no extra reservation, proposal or notification. Queue drains visibly<br>再次收到任务时不能重复预留、提案或通知。操作员能看到积压任务逐步处理完。 |
| AI times out or gives a date unsupported by the schedule<br>AI 超时，或给出的交期没有排程依据 | Manual review remains usable. The proposed date has a visible source or is withheld<br>仍可人工处理。无法提供来源的日期不能作为承诺发给客户。 |
| Gmail reconnects after uncertain delivery<br>发信结果不明确，稍后 Gmail 恢复连接 | Reconciliation updates the order and mailbox together. No automatic or accidental duplicate<br>订单和邮箱应一起更新，避免系统或员工重复发信。 |
| Two operators edit one draft, then one loses permission<br>两人同时修改草稿，其中一人随后失去权限 | Conflict is visible, unsaved text is recoverable and the revoked operation fails without changing the record<br>提示版本冲突，保留未保存的文字。被撤权的人不能再修改正式记录。 |
| Offline laptop reconnects after cancellation<br>笔记本离线期间订单被取消，随后重新联网 | Old action is rejected, current order replaces cached state and no send occurs<br>拒绝旧操作，显示最新订单状态，不发送已取消订单的邮件。 |

## Delivery sequence ｜ 六、开发顺序、比赛演示与工厂试用

1. **Stabilize the demo environment.** Release owner isolates demo services, disables external delivery, pins a tested client/backend pair and prepares a resettable dataset. QA runs the production build and Electron path three times from a clean state. Keep a recorded walkthrough for venue outages.<br>**先准备稳定的比赛环境。** 隔离测试服务，关闭对外发信，固定已验证的前后端版本。准备可复原的数据，使用正式打包版本从初始状态连续演练三次。另备一段录屏应对现场断网。
2. **Protect decisions.** Backend owner addresses P0 review, delivery and startup behavior. Add tests for concurrency, crash recovery and stale versions before enabling edits. Operations verifies storage and restore before using customer data.<br>**先保证关键决定可靠。** 后台团队处理 P0 风险。启用编辑功能前，测试多人同时操作、系统重启和旧版本审批。使用真实客户数据前，运维人员必须成功恢复一次备份。
3. **Simplify one complete journey.** Desktop owner builds My work, the order header and shared reply composer. Prioritize private Ping history deletion. Defer prompt editing. Observe first-time users, record wrong turns and fix the largest delay before extending the redesign.<br>**先做好一条完整流程。** 优先开发“我的工作”、订单顶部摘要和统一邮件编辑器。Ping 优先支持删除私人聊天，修改提问留到后续。观察新用户在哪一步走错或停留最久，优先解决那个问题。
4. **Run the competition story.** In three minutes, open a new PO, correct an extracted quantity with visible source evidence, show why a machine fault changes the promise, compare plans, approve one, edit the reply and show the captured delivery and audit trail. Label simulated inputs clearly. Measure elapsed decision time, missed conflicts and duplicate sends against the same task performed manually. Report only observed results.<br>**三分钟比赛演示。** 打开新订单，对照原件纠正数量。模拟机器故障，展示交期为什么变化，比较方案并批准其中一个。最后编辑邮件，展示测试收件箱和操作记录。明确标出模拟数据，用同一任务比较人工和系统处理时间、漏掉的冲突和重复发信次数，只展示实测结果。
5. **Pilot with one team.** Start read-only alongside the existing process. Compare promised dates with planner decisions and actual completion across normal and disrupted shifts. Track extraction corrections, false feasible plans, stale data duration, approval time and manual overrides. Review data retention, AI provider handling, customer permissions, signed installer distribution and rollback ownership. Enable supervised writes only after restore, outage and reconciliation drills pass. Pause writes on a duplicate send, over-reservation, unexplained plan discrepancy or missing audit record.<br>**先在一个团队试用。** 让系统只读运行，对照计划员的决定和实际完工时间，尤其记录系统误判为能按时交付的情况。检查数据保留、AI 服务商处理数据的方式、权限、安装包签名和回退负责人。恢复、断网和邮件核对演练通过后，再允许人工监督下修改生产数据。一旦出现重复发信、超量预留、无法解释的排程差异或操作记录缺失，立即暂停写入。

## Original verification record ｜ 七、初次评估时的验证记录

- Desktop typecheck passed. Default Vitest run had 33 failures across 20 files, with 241 tests passing. A repeat with two workers passed all 274 tests in 47 files in 95 seconds. React act warnings remain. Repeat in CI under fixed resources and retain failure traces. The cause of the discrepancy is unconfirmed.<br>**桌面端。** 代码类型检查通过。首次运行 274 项测试，其中 33 项失败。改为同时运行两个测试进程后，47 个文件中的 274 项测试全部通过，用时 95 秒。仍有界面更新相关警告。两次结果不同的原因尚未查清，需要在固定环境重复验证。
- During the initial review Docker Desktop's Linux engine was unavailable and the available Python lacked pytest. Backend, migration and full Electron integration tests remain outstanding. No live mailbox, factory, hosted database or external deployment was used.<br>**后台和整套系统。** 初次评估时本机 Docker 服务不可用，Python 环境也缺少 pytest 测试工具。因此后台、数据库升级和完整桌面操作流程还没有验证，也没有连接真实邮箱、生产数据库或工厂设备。桌面测试通过不能说明整套系统已经可以正式上线。
- The initial review preceded implementation. See the local fixes above for the current status.<br>**本次交付范围。** 这份报告列出风险、改进方案和验收方法。初次评估时只更新了文档，后续进度请参阅上方的本地修复说明。
