# Work plan for Claude Code

Solomon wants to get this running. Work through these stages in order. Read `CLAUDE.md` first; its rules apply to everything here.

Track progress with a task list. After each stage, tell Solomon in two or three plain sentences what is done and what you need from him next. Ask one question at a time.

---

## Stage 0. Get set up (about 30 minutes)

1. Check Node 22+, Git and the Azure CLI. Help him install what is missing.
2. Help him make a **private** GitHub repository under his own personal account (not a work account) and push this folder to it. He owns it from day one.
3. In `server/` and `app/`: `npm ci`, then `npm run check` (server) and `npm run typecheck && npm test` (app). Everything must pass before you change anything.

## Stage 1. Fixes from the outside review (before any deploy)

Do these one at a time. For each: change the code, add or update a test that proves it, and run `npm run check`. Commit after each one.

1. **Lost-phone race.** `server/src/api/auth.ts`: a token renewal that runs at the same moment as "Cut off" can overwrite `revoked: true`. Make device writes conditional (Cosmos etag / `ifMatch`; give `MemoryStore` the same behavior with a version number). On a conflict, re-read; if the device is revoked, refuse. Test: renewal and revocation racing, revocation always wins.

2. **Delete everything really deletes.**
   - Also delete every blob in the `exports` storage container (the api app already has access).
   - If disconnecting Gmail fails, do not hide it (`handlers.ts` currently has `.catch(() => {})`). Finish the delete, then tell the app, and the app tells Solomon: "Your data was deleted, but Gmail could not be disconnected. Remove Voice Inbox at myaccount.google.com > Security > Third-party connections."
   - Change the confirmation text in `app/src/app/settings.tsx` to say exactly what remains: drafts already saved in Gmail stay in Gmail; Azure's automatic database backups expire within 2 days; the audit log of events (no content) is kept.
   - Update SECURITY.md to match.

3. **Duplicate draft after a dropped connection.** If Google creates the draft but the server loses the reply, a retry makes a second draft. Before calling Google, record the draft as "creating" with a unique Message-ID header the server generates. On a retry that finds "creating", look for that Message-ID in Gmail drafts before creating a new one. This needs a read-only drafts lookup: first confirm in Google's Gmail API docs that `gmail.compose` allows `drafts.list` with a `q` search. If it does, add it as an allowed call (see the rule exception below). If it does not, skip the lookup and instead show "This draft may be in Gmail twice. Check Drafts."

4. **Reserve AI cost before the call.** `server/src/api/ai/guard.ts` checks the cap, calls the AI, then records the cost, so calls at the same time can overshoot. Reserve the worst-case cost first (input estimate plus `maxTokens` of output), refuse if the reservation would pass the cap, then replace the reservation with the real cost (also on failure). Test: many calls at once never pass the cap.

5. **Model prices from settings.** Move model names and prices out of the code into app settings, with today's values as defaults. Check the current names and prices on Anthropic's pricing page and update the defaults if they changed.

6. **Gmail off switch.** Add "Turn off Gmail now" in Settings. It asks the mail app to cancel the Google sign-in at Google (`POST https://oauth2.googleapis.com/revoke`), deletes the stored refresh token, and records it in the audit log. The status then shows "Gmail: turned off" with a button to sign in again.

**Rule exception, approved by Solomon:** fixes 3 and 6 may add exactly these Google calls to `server/src/mail/guard.ts`: the token revoke call above, and (only if the docs confirm it) the read-only drafts list. Update `server/scripts/no-send-scan.mjs` (its list of allowed names) and `server/test/no-send.test.ts` to match, and add tests that the new rules allow only that exact address and method. Nothing that sends, changes or deletes email, ever.

7. The AI cap default is already lowered to $10. Leave it.

## Stage 2. Three features for Phase 1

Check the Expo SDK 58 docs before using any Expo API (see `app/AGENTS.md`).

1. **Recurring reminders.** Tasks can repeat: daily, weekdays, weekly on chosen days, monthly, yearly. Marking one done creates the next one with its reminder. The AI understands "every Monday", "every weekday", "on the 1st of each month". Repeat times follow Solomon's time zone, including across daylight saving changes. Add server and app tests.

2. **Faster voice access.**
   - A home screen widget with a mic button, using `expo-widgets` if it supports this on Android in SDK 58.
   - An app shortcut ("Dictate" when you long-press the app icon).
   - Both open `voiceinbox://capture`, which starts listening right away (after the app lock, if it is due).
   - Optional, only if simple: a Quick Settings tile. Skip it if it needs a lot of native code.

3. **Languages: English and Hebrew.**
   - Settings shows the dictation languages this phone can do offline, using expo-speech-recognition's supported-locales check. Offer English and Hebrew if available, with a way to download the offline Hebrew model if the phone allows it.
   - Long-pressing the mic switches language. The app sends the language with each capture.
   - Update the AI instructions: Solomon often speaks English mixed with Hebrew and Yiddish words, which the phone may spell oddly; work out the meaning, keep names and terms as he said them, and write task text in the language he spoke.
   - Hebrew text must display right to left correctly in the lists and in drafts.
   - Yiddish-only dictation is not supported by Android speech recognition. Do not add an outside transcription service.

Update TESTS.md with tests for the new features (recurring reminder fires and repeats; widget and shortcut start dictation; Hebrew dictation creates a Hebrew task; mixed English and Hebrew is understood; Gmail off switch works).

## Stage 3. Deploy

Follow `SETUP.md` with Solomon, step by step. Before the first deploy:

1. `az bicep build` on both files in `infra/` and fix any error.
2. Create the resource group, run `az deployment group what-if`, and show Solomon a short plain summary.
3. Expect small fixes on the first real run (Flex Consumption limits, settings). Check the Azure docs before changing anything.

He puts secrets in himself, in his own terminal (`npm run set-secret`). Never in this chat.

## Stage 4. Phone

Build the APK with EAS, help him install it, back up the signing key to his password manager, and sign in with the **test Gmail**.

## Stage 5. Tests

Go through TESTS.md with him, one test at a time, and fill in the dates. Fix what fails. His real Gmail is connected only after every test passes and he says so (SETUP.md step 9).

## Later, not now

- When a programmer joins: give them a separate, throwaway Azure deployment (a different `resourceGroup` and `prefix` in a copy of `deploy.config.json`) with fake data. They never get access to Solomon's real deployment.
- Phase 2 (Calendar, reading email, briefings) starts after a few weeks of real use.
