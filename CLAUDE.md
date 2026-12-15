# Voice Inbox: guide for Claude Code

This is Solomon Halpern's personal voice-capture app: an Android phone app (Expo) and a small server on his own Azure account. It is a personal project, fully separate from his employer. Do not connect, reference or use any work account, work email or work system.

Solomon is not a programmer. Talk to him in plain English, keep answers short, explain one step at a time, and do not use em dashes. When something needs him (a sign-in, a click in a web page, a password), say exactly what to click and wait.

## Rules that never change

1. **Never send email.** The app only creates Gmail drafts. Never add a Gmail send, modify, trash, delete or full-access permission, never add a new Google API address to `server/src/mail/guard.ts`, and never weaken `server/scripts/no-send-scan.mjs` or the tests in `server/test/no-send.test.ts`. If a task seems to need any of this, stop and ask Solomon. The only approved exception is in `WORKPLAN.md` Stage 1 (the Google token revoke call, and a read-only drafts lookup if Google's docs confirm it).

**Current work:** follow `WORKPLAN.md` in order.
2. **Run `npm run check` in `server/` before every deploy and every commit.** It runs the type check, the no-send scan and the tests. Do not deploy if it fails.
3. **Test Gmail first.** The server only accepts the Google account in `OWNER_EMAIL`. It starts as the separate test Gmail. Do not change it to Solomon's real Gmail until every test in `TESTS.md` has passed on his phone and he says so.
4. **Secrets never pass through this chat.** Never ask Solomon to paste a key, password or token into Claude Code, and never print one. He puts secrets in himself, in his own terminal window, with `npm run set-secret -- <name>` (it hides what he types). Never write a secret into a file in this repo.
5. **No private text in logs.** Server logs go through `server/src/shared/log.ts`, which only keeps allow-listed fields. Do not log task text, email text, names, tokens or AI prompts.
6. **No private text on the lock screen.** Notifications say "Tap to see it." unless Solomon turns on the setting himself.
7. **Android only** for now. Do not add iPhone work.

## Where things are

| Folder | What it is |
|---|---|
| `app/` | The Android app (Expo SDK 58, Expo Router, TypeScript). See `app/AGENTS.md` for Expo rules: check the versioned Expo docs, never trust memory for Expo APIs. |
| `server/src/api/` | The "api" Function app. The phone talks to it. It has no Google access. |
| `server/src/mail/` | The "mail" Function app. The only code that can reach Gmail, and only to create drafts and look up contacts. |
| `server/src/shared/` | Storage (Cosmos DB), settings, logging, secrets. |
| `server/test/` | Tests (vitest). |
| `infra/` | Azure setup (Bicep). `main.bicep` makes everything; `access.bicep` gives each app only its own secrets. |
| `server/scripts/` | `deploy.mjs`, `set-secret.mjs`, `build.mjs`, `no-send-scan.mjs`. |
| `SETUP.md` | Step-by-step first setup. Follow it in order. |
| `SECURITY.md` | How the safety rules are enforced, and restore steps. |
| `TESTS.md` | The 34 tests that must pass on the real phone. |

## Commands

```bash
# server (from server/)
npm ci
npm run check                     # must pass
npm run build
npm run deploy                    # Azure resources + code; safe to repeat
npm run deploy -- --code          # code only
npm run deploy -- --infra         # Azure resources only
npm run restore -- <file> <name>  # load a backup into a new container (after build)
# Solomon runs this one himself, in his own terminal:
npm run set-secret -- anthropic-api-key

# app (from app/)
npm ci
npm run typecheck && npm test
npx eas-cli build -p android --profile preview   # makes an installable APK
```

## First time on Solomon's computer

Work through `SETUP.md` with him. Before running anything against Azure:

1. Check tools: `node --version` (22 or newer), `az --version`, `git --version`. Help him install what is missing.
2. Validate the Azure templates: `az bicep build --file infra/main.bicep --stdout > /dev/null` and the same for `infra/access.bicep`. These were written but could not be checked with the Bicep compiler where they were built, so fix any error it reports before the first deploy. Then run `az deployment group what-if` once the resource group exists, and show Solomon the summary before deploying.
3. Nothing in this repo has run against real Azure, Google or Anthropic yet. Expect small fixes on the first deploy. Check each one against the official docs before changing code, and keep the rules above.

## Things known to need a real-world check

- Flex Consumption limits: if Azure rejects `maximumInstanceCount: 40` or `instanceMemoryMB: 512`, use the nearest allowed value.
- Google "Personal" audience mode with the `gmail.compose` permission. If Google refuses it, fall back to "Testing" mode with the test Gmail added as a test user, and tell Solomon that sign-in then lasts only 7 days (test 19 will fail until the app is verified or Personal mode works).
- Expo push notifications need a Firebase (FCM) setup. They are optional (used only for "AI paused" and similar notices). Reminders are local and work without them.
- Duplicate-draft guard (Stage 1 fix 3): confirm Gmail keeps the server's `Message-ID` header on a draft made through the API and that `drafts.list` with `q=rfc822msgid:<id>` finds it. Test it once with the test Gmail. If it does not, the retry simply creates the draft again (the old behaviour), so switch to showing "This draft may be in Gmail twice. Check Drafts."
- Home screen widget (Stage 2.2): the tap uses `openURL` from `@expo/ui/jetpack-compose/modifiers`. It is in the SDK 58 package code for Android widgets but not on the widgets docs page, so confirm the tap opens `voiceinbox://capture` (test 29). If it does nothing, check the current Expo widgets docs for the supported way.
- Hebrew dictation: whether this phone lists Hebrew as installed (Android 12 and older do not say), and whether "Download for offline" works on his Android version (tests 31 to 33).
- The first sign-in on the phone, the encrypted database (`PRAGMA cipher_version` must return a value), and on-device speech on his phone model.
