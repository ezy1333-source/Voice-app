# Security

## 1. Email is never sent

Gmail has no "drafts only" permission: the `gmail.compose` permission that allows drafts also allows sending. So the protection is built into the code and checked three ways.

**How it is built**

- Only the "mail" server ever holds the Google sign-in. The "api" server the phone talks to has no Google access at all; it cannot even read the Google secrets in Key Vault.
- Every request the mail server makes to Google goes through `server/src/mail/guard.ts`, which allows exactly six calls (exact address and method): refresh the sign-in, cancel the sign-in at Google ("Turn off Gmail now"; the token goes in the request body, never the address), create a draft, find a draft this server created (read-only, by its exact Message-ID only, used to avoid a duplicate draft after a lost reply), and two contact searches. Anything else is blocked before it leaves, and redirects are refused.
- The app asks Google only for: sign-in, email address, `gmail.compose`, and read-only contacts.

**The three checks**

1. **Code scan** (`npm run scan:no-send`): fails if any send, trash, delete or modify address, a send or full-access permission, or a Google address outside `server/src/mail/` appears anywhere in the server or app code, or if the allow-list is anything other than the reviewed calls.
2. **Tests** (`server/test/no-send.test.ts`): prove the guard blocks the send address, other methods, look-alike addresses, redirects and extra paths.
3. **Real check** (TESTS.md test 9 and 11): after using the app with the test Gmail, its Sent folder must be empty.

Checks 1 and 2 run on every deploy (`npm run check`) and on every push to GitHub.

## 2. Accounts and access

- **Owner only:** the server accepts one Google account, set in `OWNER_EMAIL`. The Google sign-in must show that address as verified, and must include the drafts permission.
- **Phones:** each phone gets its own pass (1 hour) and renewal pass (30 days, replaced on every use). The server stores only scrambled versions (HMAC with a secret pepper), never the passes themselves.
- **Lost phone:** Settings > Signed-in phones > Cut off. That phone is refused immediately, and the next time it connects it erases its own copy and signs out. If the phone has been offline more than 72 hours, it locks itself until it can check in.
- **Sign-in hand-off:** Google sends you back to the server, which gives the app a one-time code valid for 5 minutes and tied to a random value only that phone knows.

## 3. Secrets

All secrets live in Azure Key Vault, each with its own access:

| Secret | api app | mail app |
|---|---|---|
| anthropic-api-key | read | none |
| device-token-pepper | read | none |
| internal-call-key | read | read |
| google-client-secret | none | read |
| google-refresh-token | none | read and write |

Key Vault keeps deleted secrets for 90 days and cannot be purged early. Secrets are put in with `npm run set-secret`, which hides what you type and keeps it out of shell history and chats. No secret is in the code, the app or GitHub.

The AI key is on the server only. The phone never holds an AI key or a Google token.

## 4. Data

- **On the phone:** an encrypted database (SQLCipher). The key is random, kept in Android's secure storage, and only usable on that phone while it is unlocked. The app refuses to start if encryption is not on. Android backup is turned off for the app.
- **App lock:** fingerprint or PIN on opening and after 5 minutes away.
- **Lock screen:** notifications say "Tap to see it." unless you turn on showing text.
- **On the server:** Cosmos DB, encrypted at rest by Azure, reachable only by the two apps' own identities (no database keys exist).
- **Logs:** only allow-listed fields (event names, counts, error codes). No task text, email text, names, prompts or tokens. Kept 30 days.
- **AI:** what you say goes to Anthropic's API to be sorted. Anthropic does not train on API data. It is not kept by default for the models this app uses, except that content flagged for safety review can be kept up to 2 years.
- **Audit log:** sign-ins, phones cut off, drafts created, exports, AI changes and spending pauses are recorded (without content).
- **Turn off Gmail now** (Settings): the mail app cancels its Google sign-in at Google, replaces the stored refresh token with a "turned off" marker, and records it in the audit log. Settings then shows "Gmail: Turned off" with a "Sign in again" button. If Google can't confirm the cancel, Voice Inbox still stops using Gmail and tells you to remove it at myaccount.google.com > Security > Third-party connections. Cutting off a phone does not turn off Gmail.
- **Delete everything** (Settings): deletes, in this order, the weekly export copies in the `exports` storage container, the Gmail connection (cancelled at Google, then the stored Google sign-in removed), and every record in the database, including phone passes. Then it clears this phone and signs it out. If the export copies cannot be deleted, it stops before deleting anything else, so you can try again. If Gmail cannot be disconnected, your data is still deleted and the app says so: remove Voice Inbox yourself at myaccount.google.com > Security > Third-party connections. What remains afterwards:
  - Drafts already saved in Gmail stay in Gmail.
  - Azure's automatic database backups expire within 2 days.
  - Deleted export copies can be recovered in Azure for 14 days (storage soft delete), then they are gone.
  - The audit log of events (no content) is kept, including a record of the deletion.

## 5. Spending limits

- Server cap: AI work stops at the monthly cap (`AI_MONTHLY_CAP_USD`, default $10) and a daily request limit. Before each AI call the server reserves its worst-case cost (the whole prompt counted at one token per byte, plus the full output allowance) and refuses the call if that would pass the cap; afterwards the reservation is replaced by the real cost, or given back if the call failed. So calls made at the same moment can never go over the cap. Model names and prices come from settings (`aiFastModel`, `aiSmartModel`, `aiPrices` in `deploy.config.json`, which `npm run deploy` puts in the app settings). Check `aiPrices` against Anthropic's pricing page when prices change. A model missing from the list is charged at the highest listed price, and if the setting is broken the server uses the built-in prices (checked on 2026-12-15) and logs `ai_prices_invalid_using_defaults`. You get one notice. Dictation is kept and can be sorted after the cap is raised or next month.
- Anthropic Console: set your own monthly limit there too.
- Azure: monthly budget with alerts at 80% (actual) and 100% (forecast). Log storage is capped at 1 GB a day.

## 6. Backups and restore

- **Cosmos DB backup:** automatic every 24 hours, 2 copies kept. To restore one, open an Azure support request for the database account (periodic backups are restored by Azure support).
- **Weekly export:** every Sunday the server saves a full export to the `exports` container in your storage account, kept 90 days.
- **Phone export:** Settings > Export (JSON or CSV) at any time.

**Restoring from an export** (TESTS.md test 22):

1. Download the export: in the Azure portal, storage account > Containers > exports, or use Settings > Export on the phone.
2. From `server/`: `npm run build`, then `npm run restore -- path/to/export.json records-restored`. This makes a new, empty container and loads the file into it. It refuses to load into a container that has data.
3. Run the two `az functionapp config appsettings set` lines it prints, to point the server at the restored copy.
4. Sign in again on each phone. (Phone passes are deliberately not in exports.)

## 7. Handing work to a programmer

- Give access to the GitHub repository and, if needed, a separate Azure user with Contributor on the `voice-inbox` resource group only. Never share your own logins.
- They test with the test Gmail only. They never see your real email.
- When done: remove their GitHub and Azure access, then run `npm run set-secret -- internal-call-key --generate`, make a new Anthropic key and set it, and make a new Google client secret and set it. Optionally `npm run set-secret -- device-token-pepper --generate` (signs out every phone).

## 8. Reporting a problem

If you think something is wrong (an email was sent, a strange phone appears in Signed-in phones), cut off all phones, remove the app's access at myaccount.google.com > Security > Third-party connections, and rotate the secrets as in section 7.
