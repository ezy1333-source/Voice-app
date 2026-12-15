# Setup

Follow these in order. Claude Code can do the typing for most steps; the steps marked **You** need you to click or type something yourself.

Keep every password, key and recovery code in your password manager as you go. Use your own personal card everywhere.

## 1. Accounts (You)

| Account | What it is for | Notes |
|---|---|---|
| GitHub | Holds the code | Make a **private** repository and push this folder to it. |
| Microsoft Azure | Runs the server | Pay-as-you-go. Expected cost is a few dollars a month or less; a budget alert is set up for you. |
| Anthropic Console (console.anthropic.com) | The AI that sorts what you say | Add a card and set a monthly spend limit in the Console as a second safety net. Make one API key named "voice-inbox". |
| Expo (expo.dev) | Builds the Android app | Free plan is enough. |
| A new test Gmail | For testing | A brand new Gmail with a few fake contacts, including two named Mike. Never your real one. |
| Google Cloud | Lets the server create Gmail drafts | You will make two projects: one now (test Gmail), one later (real Gmail). |

## 2. Tools on your computer

Claude Code will check for these and help install them: Node.js 22 or newer, Git, Azure CLI (`az`).

## 3. Google Cloud project for the test Gmail (You)

Sign in to console.cloud.google.com **as the test Gmail** (not your real one).

1. Create a project named `voice-inbox-test`.
2. APIs and Services > Library: turn on **Gmail API** and **People API**.
3. Google Auth Platform > Branding: app name "Voice Inbox", your test Gmail as support and developer contact.
4. Google Auth Platform > Audience: choose the personal-use option (only the account that created the project can sign in; no Google review). If that option is not offered, choose External, leave it in Testing, and add the test Gmail under Test users.
5. Google Auth Platform > Data Access > Add scopes: `openid`, `.../auth/userinfo.email`, `.../auth/gmail.compose`, `.../auth/contacts.readonly`, `.../auth/contacts.other.readonly`. Nothing else.
6. Google Auth Platform > Clients > Create client > **Web application**, named "voice-inbox-server". Leave the redirect URI empty for now. Copy the **Client ID** (not secret) to give to Claude Code. Keep the window open for the secret in step 5 below.

## 4. Deploy the server

1. Copy `deploy.config.example.json` to `deploy.config.json` and fill it in:
   - `ownerEmail`: the **test** Gmail
   - `googleClientId`: from step 3
   - `alertEmail`: where budget alerts go
   - `location`: e.g. `eastus2`
2. `az login` (**You** sign in to Azure in the browser).
3. From `server/`: `npm ci`, then `npm run deploy`. The first run takes about 10 minutes.
4. The end of the deploy prints a **Google redirect URI**. **You**: in Google Cloud, open the client from step 3.6 and add it under Authorized redirect URIs. Save.

## 5. Put in the two secrets (You, in your own terminal window)

Open a normal terminal (not Claude Code), go to the `server` folder, and run each line. Paste the value when asked; it will not show.

```
npm run set-secret -- anthropic-api-key
npm run set-secret -- google-client-secret
```

The Google client secret is on the client page from step 3.6. The server picks up new secrets within 5 minutes.

## 6. Build the phone app

From `app/`:

1. `npm ci`
2. `npx eas-cli login` (**You** sign in to Expo)
3. `npx eas-cli init` (links the app to your Expo account; writes the project ID into `app.json`)
4. `npx eas-cli build -p android --profile preview`. This builds in Expo's cloud and gives a link to an installable APK.
5. **Signing key backup:** `npx eas-cli credentials -p android` > download the keystore. Store it and its passwords in your password manager. Without it you can never update the app under the same name.

## 7. Install and sign in (You)

1. On the phone, open the build link, download the APK and install it (allow "install unknown apps" for your browser when asked).
2. Open Voice Inbox, set up the fingerprint or PIN when asked, and tap **Sign in with Google**. Use the **test Gmail**.
3. Say: "Remind me to call the agent tomorrow at 2 pm." A task with a reminder should appear.

## 8. Run the tests

Work through `TESTS.md` and write the date next to each test as it passes.

## 9. Switch to your real Gmail (only after all 26 tests pass)

1. Settings > Delete everything, to clear the test data. This also signs the phone out and disconnects the test Gmail.
2. Make a second Google Cloud project, `voice-inbox`, **signed in as your real Gmail**, exactly as in step 3.
3. In `deploy.config.json` change `ownerEmail` to your real Gmail and `googleClientId` to the new client ID. Run `npm run deploy -- --infra`.
4. Add the redirect URI to the new client, and run `npm run set-secret -- google-client-secret` with the new secret.
5. On the phone, open Voice Inbox and sign in with your real Gmail.
6. Delete the test project's client, or the whole test project, in Google Cloud.

## Optional: push notifications

Reminders work without this. Push is only used for notices like "AI paused: monthly cap reached". To turn it on, set up Firebase Cloud Messaging for the app in the Expo docs ("Push notifications setup", Android), then rebuild.

## Costs to expect

- Azure: Functions and Cosmos DB free allowances cover one person's use; storage and logs are cents. Budget alert at 80% of the amount in `deploy.config.json`.
- Anthropic: a few cents per day of normal use with Claude Haiku 5.5. The server stops AI work at the monthly cap (default $10) and tells you.
- Expo: free plan.
