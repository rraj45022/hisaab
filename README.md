# Hisaab

Split expenses with a small group, by voice or by typing. It works in any browser and as an Android app.
Say “358 split for Zomato order” and it fills in the expense for you to confirm.

## Put it online (free)

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up) (no card) and [Node.js](https://nodejs.org) 22 or newer.
In this folder, run:

```bash
npm install
```

```bash
npm run setup
```

A browser opens so you can log in to Cloudflare. The script then creates the database, uploads the app and
prints your address and a private link for creating the first account. If Cloudflare asks you to pick a
`workers.dev` name, choose any; it becomes part of your address.

`wrangler.jsonc` then holds your database id. If you host your own copy of this repository, first replace the
`database_id` in that file with `00000000-0000-0000-0000-000000000000`.

After setup, connect the repository in Cloudflare (**Workers & Pages → hisaab → Settings → Builds**) and every push to
`main` goes live by itself. Changes in `migrations/` are not applied by that; run `npm run deploy` for those.

## Invite people

1. Create a group, open **Members** and add each person by the name you say aloud.
2. Send each person their own invite link. It works once and expires in 7 days.
3. They open it in a browser, or install the Android app and paste the link on its first screen.

## Things you can say

- “358 split for Zomato order”
- “Amit paid 1200 for dinner with Priya”
- “Split 900 for cab between everyone except Rohan”
- “200 each for lunch”, “1.5k for groceries yesterday”, “200 plus 150 for snacks”

You can type the same sentences. Nothing is saved until you press **Add expense**.

## Search

Tap **Search** on the home screen to look through every group and your khata, or inside a group or a person's page to
search only there. Type a name, note, amount or date: “Zomato”, “Amit 500”, “12 Jan”. Every word has to match. What you
type stays on your device.

## Summary

Tap **Summary** at the top of a group or a person's khata for totals by month, person, category and item. Choose a period, and
in a group one person, to narrow it down. Entries count as the same item when their descriptions or notes match.
Categories such as Food, Travel and Bills are guessed from the words in each entry (`public/categories.js`); tap one to see
what is in it.

## Who can see and change what

- Everyone in a group sees all of that group's expenses. People outside it see nothing.
- Members of a group can see each other's mobile number or email, so they can send bills by WhatsApp or email,
  and any UPI ID a person adds. Changes to a UPI ID are listed in **Activity**.
- Hisaab opens UPI apps but never handles money and cannot tell whether a payment succeeded.
- An expense can be changed or deleted by whoever added it, whoever paid, or a group admin. Every change is listed in **Activity**.
- Nobody can sign up without an invite link.

- Say khata entries in English or Hindi typed in English letters: “gave Ramesh 500 for petrol”, “Suresh se 200 liye”.
- **My khata** is private unless you share one with the person it is about. They must accept, by link or by a request to
  their number. Then both see all its entries, and each can change only their own. Otherwise only you see it. Picking from phone contacts saves only
  the person you choose.

## Security

- Passwords are stretched on the device (PBKDF2, 600,000 rounds) and never sent. The server stores only a salted hash
  keyed with a secret kept outside the database.
- Login uses an HttpOnly, Secure, SameSite=Strict cookie. Sessions, invites and recovery codes are stored only as hashes.
- Login attempts are limited. Requests from other sites are refused, and a strict content policy blocks injected scripts.
- Mobile numbers and emails are used as login names. They are **not** verified by SMS or email, because SMS costs money.
- Voice is turned into text by the phone's or browser's speech service, usually Google's. Hisaab never stores audio.
- Never change the `PEPPER` secret in Cloudflare: every password would stop working.

## Android app

Building needs the Android SDK (Android Studio includes it):

```bash
cd android && ./gradlew assembleRelease
```

The APK appears in `android/app/build/outputs/apk/release/`. To skip the address screen, add
`-PhisaabServer=https://your-address.workers.dev`.

The website offers `public/hisaab.apk` for download. It is built for one server address, so replace it with your
own build if you host a copy, then run `npm run deploy`. For each new Android version, raise `versionCode` and
`versionName` in `android/app/build.gradle` and match them in `public/version.json`, which **Check for updates** reads.

`android/keystore/` holds the signing key (`hisaab.jks` and `signing.properties`). It is deliberately not in this
repository; without it the build produces an unsigned APK. Back it up and keep it private: phones only accept updates signed with the same key.

## iPhone

There is nothing to build. Open the site in Safari, tap **Share**, then **Add to Home Screen**. If Safari's own speech
service is unavailable, the mic on the iPhone keyboard works in the same box.

## Develop

Copy `.dev.vars.example` to `.dev.vars`, run `npm run dev`, then open `http://localhost:8787/#setup=local-setup`.
Run `npm test` and `npm run test:api` for the web app, and `./gradlew test` in `android/`.

The font is Anek Latin (SIL Open Font License, see `public/fonts/LICENSE.txt`).
