# Shared Gmail integration

Factory Commit supports one shared organisation Gmail mailbox, managed by Admin users only. Legacy IMAP remains the default (`MAIL_SOURCE=imap`); IMAP and Gmail never poll the same mailbox simultaneously.

## Google Cloud OAuth setup

1. In Google Cloud Console, enable the **Gmail API**.
2. Configure the OAuth consent screen as **External** in **Testing** mode and add the organisation Gmail address as a test user.
3. Restrict scopes to the two configured Gmail scopes only:
   - `https://www.googleapis.com/auth/gmail.readonly`
   - `https://www.googleapis.com/auth/gmail.send`
4. Create an OAuth **Desktop app** client (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`).

> In Google Testing mode, refresh tokens expire after roughly 7 days. When a token expires or is revoked, the backend clears the stored token, stops polling without hot-looping, notifies admins (`mail.connect`), and surfaces **Reconnect Google** in **Settings -> Mailbox**. Reconnecting must use the same organisation mailbox address so mail histories are never mixed.

## Backend configuration

Set these environment variables on the backend (and order-agent worker):

- `MAIL_SOURCE=gmail` (default is `imap`)
- `GMAIL_POLL_IN_API=true` if your local launcher runs the API without a separate order worker. Docker Compose and Render already start a mail worker.
- `MAIL_TOKEN_KEY` — a valid Fernet key used to encrypt refresh tokens and PKCE verifiers at rest. Generate one with:
  ```bash
  python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
  ```
- `GOOGLE_CLIENT_ID` — Google OAuth Desktop app client ID
- `GOOGLE_CLIENT_SECRET` — Google OAuth Desktop app client secret

OAuth client secrets, PKCE verifiers, and Google tokens stay on the backend only and are never returned to the renderer, client storage, or logs.

## Connecting from the desktop app

1. Open **Settings -> Mailbox** as an Admin in the Electron desktop app.
2. Click **Connect Google** (or **Reconnect Google**).
3. Electron opens a temporary IPv4 loopback listener (`http://127.0.0.1:<ephemeral-port>/oauth/google/callback`), requests a PKCE authorization URL from the backend, opens Google consent in the system browser, and forwards the returned `code` and `state` directly to `POST /api/integrations/google/connect/complete`.
4. To stop syncing and sending, click **Disconnect** (existing mail records and delivery history are preserved).

## Permissions and delivery policy

- `mail.connect` (Admin only, never grantable): connect, disconnect, and inspect mailbox status.
- `email.view`: read stored inbound/outbound mail and download attachments.
- `email.draft`: draft plain-text client emails from verified order facts (`POST /api/emails/outbound` or assistant `draft_client_email`).
- `email.send`: approve or reject `send_email` action proposals and create explicit resend drafts.
- **At-most-once automatic sending**: sending intent is committed before contacting Google, and sends are never retried automatically. Uncertain outcomes (`unknown`) are reconciled against Gmail Sent by RFC `Message-ID`; resending requires explicit human acknowledgement and a new approval.

## Order reply and field review rollout

Release the backend and desktop client together in a maintenance window. Stage both artifacts first, pause order reviews and outbound sends, deploy the backend, upgrade the desktop clients and smoke-test both actions against a test mailbox before resuming. Older desktop clients lack the full approval payload. A newer desktop client cannot use the atomic review endpoint on an older backend. If rollback is needed, pause writes and roll back the pair together. Recheck unresolved sends against Gmail before resuming.

后端和桌面端需要配套发布。先准备好两个版本，在维护窗口暂停审批和发信，部署后端，再更新桌面端。用测试邮箱验证审核和发信后再恢复使用。旧版客户端缺少完整审核信息，新版客户端也无法在旧后端提交新的审核请求。如需回退，应一起回退，并在恢复前核查所有发送结果不明的邮件。

- Read the latest draft with `GET /api/orders/{id}/customer-message`. Both `/send` and `/sent` accept the reviewed `message_id` (preview ID), `recipient` (preview send_to, possibly null for manual marking), `subject` and `draft_text`. Refresh and review on a conflict. A missing Sent search result leaves the attempt unresolved even after ten minutes. A later match updates the original message and advances the workflow only if the reply is still current.
- Use `POST /api/orders/{id}/fields/review` with `reviewed` mapping every field ID to the displayed triple `[value, corrected_value, needs_check]`, plus a `corrections` array of `{field_id, corrected_value}`. On conflict, reload and review changes before submitting again. Legacy PATCH remains available for draft corrections. Legacy `/fields/confirm` rejects human-corrected fields. Recreate any pending Ping field confirmation proposals that predate the revision check.

## Manual test script (live Google OAuth consent — UNVERIFIED)

> **Status: UNVERIFIED.** Automated tests verify the entire flow against a mock Google HTTP transport (`httpx.MockTransport`) and a real local loopback HTTP listener (`node --test tests/mail/google-loopback.test.cjs`), but live Google consent requires the owner's browser and Google test-user account.

1. **Google Cloud Console setup**:
   - Create or select a Google Cloud project and enable **Gmail API**.
   - Open **Google Auth Platform / OAuth consent screen**, choose **External**, keep publishing status in **Testing**, add the organisation Gmail address under **Test users**, and add only:
     - `https://www.googleapis.com/auth/gmail.readonly`
     - `https://www.googleapis.com/auth/gmail.send`
   - Under **Clients / Credentials**, create an OAuth client ID of type **Desktop app** and record `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
2. **Backend environment**:
   - Generate `MAIL_TOKEN_KEY` via `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.
   - Set `MAIL_SOURCE=gmail`, `MAIL_TOKEN_KEY`, `GOOGLE_CLIENT_ID`, and `GOOGLE_CLIENT_SECRET` in `.env` for both the API and `agent-order` worker, then start/restart them.
   - Verify startup fails fast if `MAIL_TOKEN_KEY` is missing when `MAIL_SOURCE=gmail`.
3. **Connect from Electron**:
   - Launch the Electron desktop app (not a plain browser tab) and sign in as an **Admin**.
   - Go to **Settings -> Mailbox**. Confirm status is `disconnected`, source is `gmail`, and **Connect Google** is enabled.
   - Click **Connect Google**. Your system browser should open `https://accounts.google.com/o/oauth2/v2/auth` requesting only *Read* and *Send* Gmail permissions (confirm no broader scopes appear).
   - Sign in with the test-user Gmail account and click **Allow**.
   - Browser should display `Mailbox connected. Return to Factory Commit.` on `http://127.0.0.1:<port>/oauth/google/callback`.
   - In **Settings -> Mailbox**, confirm **Account** matches the Gmail address and **Status** is `connected`. Confirm backend logs contain no access or refresh tokens.
4. **Inbound sync & conflict check**:
   - Send a test email with a valid PDF PO attachment to the connected Gmail address (optionally put a conflicting quantity in the email body).
   - Wait one poll cycle (`EMAIL_POLL_SECONDS`) and verify the order appears in **Orders**, the email appears in `GET /api/emails` as plain text, and any body-vs-attachment disagreement is flagged for Sales field review.
5. **Outbound send proposal**:
   - As Sales or Manager, ask the assistant to draft and propose sending a client email for a reviewed order.
   - Open the proposal in **Approvals -> Chat proposals**, verify recipient, subject, plain-text body, and at-most-once policy, then click **Approve and send** and confirm.
   - Verify the email arrives in the recipient's inbox and appears in the connected Gmail **Sent** folder with status `sent` in the app.
6. **Disconnect & reconnect**:
   - As Admin in **Settings -> Mailbox**, click **Disconnect** and confirm. Verify status becomes `revoked`, polling stops, and existing orders/emails remain intact.
   - Click **Reconnect Google** with the same mailbox to confirm reconnection succeeds cleanly (and that attempting to connect a different Gmail address is rejected).

### Edit an order reply ｜ 编辑订单回复

Use **Edit reply** on an unsent order draft. Save sends `PATCH /api/orders/{id}/customer-message` with `message_id`, `opening` and `closing`. The server keeps the reviewed facts paragraph and original subject. A changed draft receives a new ID. A stale or delivery-locked request returns 409. Copy any unsaved text before cancelling. Check the recipient, the complete wording and the commitment before approving delivery. Saving never sends mail.

在订单的未发送草稿中选择“编辑回复”。可调整开场白和结尾，系统保留已审核的订单事实段和主题。保存修改后生成新版本，不自动发送。若其他人已更新草稿或发件状态未确定，系统拒绝覆盖。取消前先复制未保存的文字，发送前核对收件人、完整措辞和交期。
