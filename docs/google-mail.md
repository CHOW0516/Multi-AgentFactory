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
