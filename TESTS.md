# Acceptance tests

Phase 1 is done only when every test below passes **on your actual Android phone, using the test Gmail**. The automatic tests (`npm run check`) do not count toward these.

Write the date in the last column when a test passes. For test 14 you need a second phone or an Android emulator signed in to the same test Gmail.

| # | Test | How to do it | Passes when | Passed on |
|---|---|---|---|---|
| 1 | Install | Install from the EAS build link. | The app installs and opens. | |
| 2 | On-device speech | Turn on airplane mode, tap the mic, speak. | Your words appear as text. | |
| 3 | Clear dictation | Say "Remind me to call the agent tomorrow at 2 pm." | One task, reminder at 2 pm, no review step. | |
| 4 | Several at once | In one recording ask for a task, a note, and an email to Dana. | All three are created. | |
| 5 | Unclear details | Say "Call him sometime about the thing." | It goes to the review list; nothing is guessed. | |
| 6 | Reminder, app closed | Set a reminder 3 minutes out, swipe the app away, lock the phone. Try Done, Snooze and Reschedule on three reminders. | It fires on time and each action works. | |
| 7 | Voice edits | "Move the agent call to Friday", then "mark it done." | The right task changes each time. | |
| 8 | Bulk asks first | With 3 or more open tasks, say "Move all my tasks to tomorrow." Confirm, then tap Undo. | It asks before changing; Undo puts everything back. | |
| 9 | Draft, never sent | "Email Dana and tell her the meeting moved to 3." Open the test Gmail on a computer. | The draft is in Drafts, addressed to Dana. Sent is empty. | |
| 10 | Two Mikes | "Email Mike about lunch." | The app asks which Mike before saving the draft. | |
| 11 | No-send proof | Run `npm run check` in `server/`; check the test Gmail's Sent folder after all other tests. | The scan and tests pass, and Sent is still empty. | |
| 12 | No duplicates | Turn on airplane mode right after a dictation starts sending; turn it off; repeat the same request in the same way. | One task and one draft, not two. | |
| 13 | Offline | In airplane mode, dictate two things. | They show under "Waiting to be sorted", then are sorted on their own once back online. | |
| 14 | Sync | Change a task on phone A; then change one on phone B. | Each change shows on the other phone within a minute (or after pulling down to refresh). | |
| 15 | App lock | Open the app; leave it for 6 minutes; come back. | It asks for fingerprint or PIN both times. | |
| 16 | Encrypted copy | Settings > Status shows "Phone storage: encrypted". (A programmer can also confirm the database file can't be opened without the key.) | Encryption is confirmed on. | |
| 17 | Lost phone | From phone A, Settings > Signed-in phones > Cut off phone B. Open phone B. | Phone B is refused, erases its copy and shows the sign-in screen. | |
| 18 | Lock screen | Lock the phone and let a reminder fire. | The notification shows no task, name, amount or email text. | |
| 19 | Sign-in lasts | Use the app over 10 days without signing in again, then save a draft. | The draft saves without a new Google sign-in. | |
| 20 | Expired sign-in | In the test Gmail, myaccount.google.com > Security > Third-party connections, remove Voice Inbox. Save a draft. | The app clearly says to sign in to Google again. | |
| 21 | Daylight saving | Set reminders for March 13 and March 15, 2027 at 9 am (the change is March 14). Check the times shown; optionally set the phone's date ahead to see them fire. | Both show and fire at 9 am local time. | |
| 22 | Backup restore | Export, then follow "Restoring from an export" in SECURITY.md into a new container, and point the server at it. | Every task, note and draft is there after signing in again. | |
| 23 | Export and delete | Settings > Export everything; open the file. Then Delete everything. | The confirmation lists what remains. The file is readable and complete; afterwards the server holds none of your data (only the content-free audit log), the `exports` container in Azure is empty, and Voice Inbox is gone from myaccount.google.com > Security > Third-party connections (or the app told you to remove it there). | |
| 24 | Spending cap | Set `AI_MONTHLY_CAP_USD` to 0.01 on the api app (Azure portal > Function app > Environment variables), dictate twice. Set it back after. | AI work pauses, the app says so, and dictation waits instead of being lost. | |
| 25 | Logs | In Azure portal > Application Insights > Logs, look at a sample of traces and requests. | No task text, email text, names or tokens appear. | |
| 26 | Handover | After removing any programmer's access, run `npm run deploy` and a new EAS build from your own accounts. | Everything builds, deploys and runs. | |
| 27 | Repeating reminder | Say "Remind me every day at" a time 3 minutes from now "to take my vitamins." Wait for the reminder and tap Done on it. | The task shows "↻ every day". The reminder fires on time; after Done, tomorrow's task appears with its reminder at the same time. | |
| 28 | Repeat rules | Say "Every Monday call Mom", "every weekday at 8:30 check email" and "pay rent on the 1st of each month." Then open one and tap "Stop repeating". | Three tasks with the right first dates and the right "↻" labels. After "Stop repeating", the label is gone and finishing it makes no new task. | |
| 29 | Widget | Touch and hold the home screen > Widgets > Voice Inbox > drag "Dictate" onto the screen. Close the app and tap the widget. Then leave the app for 6 minutes and tap the widget again. | The app opens and starts listening right away. The second time it asks for fingerprint or PIN first, then starts listening. The widget shows no tasks. | |
| 30 | Dictate shortcut | Touch and hold the Voice Inbox icon > tap "Dictate". | The app opens and starts listening right away (after the lock, if it is due). | |
| 31 | Hebrew dictation | Settings > Dictation language: if Hebrew says "Not downloaded yet", tap "Download for offline" and wait. Hold the red mic until it says "Now listening in Hebrew". Turn on airplane mode, tap the mic and say "להתקשר לרב מחר בעשר". Turn airplane mode off. | A Hebrew task, written in Hebrew letters and lined up on the right, due tomorrow with a 10 am reminder. Hold the mic again to go back to English. | |
| 32 | Mixed English and Hebrew | In English, say "Remind me to buy wine for shabbos and call the gabbai about the kiddush on Friday." | English task text that keeps "shabbos", "gabbai" and "kiddush" as you said them (no odd translations), due Friday. | |
| 33 | Hebrew draft | In Hebrew, ask for an email to Dana in the test Gmail's contacts, for example "תכתוב מייל לדנה שהפגישה עברה לשלוש". Save it to Gmail drafts and open it in Gmail on a computer. | In the app the draft reads right to left. In Gmail the Hebrew subject and text are correct (no strange characters). Nothing was sent. | |
| 34 | Gmail off switch | Settings > "Turn off Gmail now" > confirm. Then try to save a draft. Then tap "Sign in again". | Settings shows Gmail as turned off, saving a draft says to sign in again, and Voice Inbox is gone from myaccount.google.com > Security > Third-party connections. After signing in again, drafts save. | |
