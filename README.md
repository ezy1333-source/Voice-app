# Voice Inbox

A personal Android app: talk to it, and it turns what you say into tasks, notes, reminders and Gmail drafts. It never sends email.

Everything runs on accounts you own: your Azure account for the server, your Anthropic account for the AI, your Google account for Gmail drafts, and your Expo account to build the app.

## How it fits together

```
 Phone app (Android)
   speech is turned into text on the phone
   tasks and notes kept in an encrypted database on the phone
        |
        | HTTPS, with a per-phone pass that can be cut off
        v
 "api" server (Azure Functions)  ----->  Anthropic (sorts what you said)
   keeps your tasks in Cosmos DB
   has NO access to Gmail
        |
        | internal key
        v
 "mail" server (Azure Functions)  ---->  Gmail: create draft, look up contacts. Nothing else.
   the only place your Google sign-in is kept (in Key Vault)
```

## What is in Phase 1

- Speak (or type) anything: several tasks, notes and email requests in one go.
- Clear requests are filed right away. Unclear ones (no date, two Mikes) go to a review list instead of being guessed.
- Reminders with Done, Snooze and Reschedule, even with the app closed. Correct across daylight saving changes.
- Change things by voice ("move the agent call to Friday"). Changes to 3 or more tasks ask first. Undo for everything.
- Email drafts land in Gmail Drafts with the right recipient. You send them yourself from Gmail.
- Works offline: dictation waits and is sorted when you are back online.
- App lock, encrypted phone storage, lost-phone cut-off, no private text on the lock screen.
- Status screen, export, delete everything, monthly AI spending cap, weekly backup.

## Start here

1. `WORKPLAN.md`: what to do next, in order.
1. `SETUP.md`: first-time setup, step by step.
2. `TESTS.md`: the 26 tests to pass on your phone before connecting your real Gmail.
3. `SECURITY.md`: how the no-send rule and the other protections are enforced.
4. `CLAUDE.md`: the rules Claude Code follows when working on this.

## Status

All code is written and the automatic checks pass (48 server tests, 8 app tests, the no-send scan, type checks). It has not yet been run against real Azure, Google or Anthropic accounts or installed on a phone. That happens during setup.
