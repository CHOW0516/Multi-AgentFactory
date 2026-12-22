# End-to-end tests

Real desktop app (Electron) against the real stack. They pass only after all five branches are merged.

1. `docker compose up -d` and seed (`docker compose run --rm seed`).
2. `cd desktop && VITE_USE_MOCKS=false npm run build`
3. `E2E_PASSWORD=<ADMIN_INITIAL_PASSWORD> npm run e2e` (on a Linux server without a screen: `xvfb-run -a npm run e2e`).

Settings (environment variables): `E2E_API_BASE_URL` (default `http://localhost:8000`), `E2E_PASSWORD`
(the seed password; falls back to `ADMIN_INITIAL_PASSWORD`), `E2E_MANAGER_EMAIL`, `E2E_SALES_EMAIL`,
`E2E_SEND_PO_COMMAND` (how to send one demo PO; default runs the simulator container).

The tests use contract endpoints for setup and the `data-testid`s listed in `docs/CONTRACT.md`
("Foundation updates", item 12) for the UI.

## Offline scenario check ｜ 离线场景测试

Use a disposable local stack with migrations applied and `python -m app.simulator seed --scenarios` in demo mode.
Build the desktop against that same loopback API and WebSocket endpoint with mocks disabled.
Set `E2E_API_BASE_URL` to the exact API origin, e.g. `http://127.0.0.1:8000`, provide the demo
`E2E_PASSWORD`, set `E2E_DISPOSABLE=yes`, and run `npm run e2e -- seeded.spec.ts` from desktop.
For a separate build, `E2E_BUILD_DIR` names the folder under desktop containing dist and dist-electron.
The test uses a fresh profile, deletes its own new chat, and changes an unsent draft. Never target a shared database.
Treat the generated test profile as sensitive. No live model or Gmail connection is needed.

仅在独立的本地演示库执行。完成数据库迁移并生成模拟场景，桌面端和测试脚本应指向同一个本地 API。
测试会使用单独的客户端配置，检查经理审批、销售私聊删除、文件预览及邮件草稿保存和重新加载。
测试会修改一封未发送的草稿，不需要真实 AI 或 Gmail。测试配置目录含会话数据，请勿共享。
