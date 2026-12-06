# Developer Assessment: Python, C++ and Android/Kotlin (Vercel + Mailgun)

A rotating 20-question test (14 multiple-choice + 6 free-text) that candidates take in a browser. After verifying their email, the candidate chooses the **Python Developer**, **C++ Developer** or **Android/Kotlin Embedded Developer (Mid-level)** assessment (and, for C++, their level). When they submit, the server grades the test and emails the **candidate name, assessment, level, score, time taken and the full answers** to your hiring inbox through Mailgun.

- **Python:** questions come from 8 modules of skill-maps.com/domains/python-developer (Databases & ORMs and Web Frameworks & APIs have been removed). The bank has 87 questions: 71 multiple-choice and 16 free-text, including 10 GitHub Actions interview questions in Testing & CI/CD.
- **C++:** standard C++ up to C++14, 8 modules (Fundamentals, STL, OOP & Generic Programming, Memory & RAII, Build/Tooling & Git, Standard Library & Errors, Testing & Debugging, Concurrency & Modern C++). The bank has 124 questions: 100 multiple-choice and 24 free-text, each tagged Beginner, Intermediate, Advanced or Expert. The candidate picks a level, and the paper is **60% their level and 20% each of the other two** (12 + 4 + 4 questions: multiple choice 10/2/2, free text 2/2/2). Expert questions stay in the bank but are never given. The level only changes the C++ paper; Python and Android/Kotlin have no levels.
- **Android/Kotlin Embedded Developer (Mid-level):** for automotive Android roles (about 5 years' experience). 8 modules: Java & Kotlin; Android Platform & Automotive (AAOS: Binder/AIDL, VHAL, Car API, SELinux, power); Android Native, JNI & C++11/14; Embedded & Hardware-Software Interaction (CAN, signal decoding, real-time limits, drivers); Debugging & Troubleshooting (logcat, ANRs, tombstones, dumpsys, Perfetto); Testing, Validation & Verification (test techniques, mocking, CTS/VTS, HIL); Linux, Build & CI/CD (AOSP build, repo, Git, Gerrit, pipelines); Agile & Collaboration (Scrum, Kanban, SAFe). The bank has 87 questions: 71 multiple-choice and 16 free-text, all pitched at mid level, and papers are built the same way as Python.
- Every candidate gets a different paper: 2–3 questions per module, with question and option order shuffled.
- **Each assessment has a time limit:** Python 30 minutes, Android/Kotlin 45 minutes, C++ 30 / 45 / 60 minutes for Beginner / Intermediate / Advanced. The time starts when the candidate presses **Start test**, and they see a **countdown**. When it reaches zero they get **5 extra minutes**. When those run out, the answers are locked and the candidate is asked to accept submitting them. The deadline is signed into the test token, so the browser can't extend it; a submission that arrives after the extension (for example, the candidate took a while to accept, or closed the page) is graded, and the result email says how long after the extension it came, marked `[LATE]`.
- **One question at a time.** A candidate must answer the current question before moving on: Next stays disabled until it's answered, and the question map only opens questions up to the first unanswered one. They can go back to earlier questions and change answers until they submit. Answers are saved in the browser (localStorage) as they go, so a refresh or a closed tab carries on where it left off, with the countdown still running (and the time-up prompt still waiting, if the time ran out meanwhile). The saved copy is deleted after a successful submit.
- **Candidates can change the assessment or level during the test** ("Change assessment"), unless the hiring team scheduled their assessment. They get a new set of questions and their earlier answers are cleared, but the start time is kept in the signed token: the time limit becomes the new assessment's, counted from when they first started. Each change is recorded and listed in the result email (when, from what, to what) and in the logs (`TEST SWITCHED`); only the final paper is graded. Up to 10 changes per test.
- **Grading happens on the server.** The browser never receives correct answers, explanations or marking keys.
- **Time is measured on the server.** The start time and deadline sit inside an HMAC-signed token, so the candidate can't change them. The countdown uses the server's clock, so a wrong clock on the candidate's computer doesn't matter. Sessions expire after 3 hours.
- **Optional exam schedule.** Schedule each candidate individually on the admin page (`/admin.html`): their email, the assessment they take and the start of their slot, in Sri Lanka time (Asia/Colombo). The slot lasts as long as the assessment. See **Scheduling who can take the test, and when** below.
- **Email is verified before the test starts.** The candidate enters their name and email, receives a 6-digit code, and enters it to begin. The verified email appears in the result email (and as its Reply-To).
- **Wrong addresses are caught before any email is sent.** Common typos get a "Did you mean …?" prompt (`gmial.com`, `.con`), and the domain must exist and accept email (DNS check). An optional Mailgun mailbox check can also reject addresses that don't exist.
- No database is needed for the test itself, and it runs on Vercel's free (Hobby) plan. The only npm dependency is `@vercel/blob`, used to save the exam schedule in a Vercel Blob store (also free on Hobby).

```
api/config.js    GET: tells the page whether email verification and the exam schedule are on, and which assessments/levels exist
api/verify-email.js  POST: emails a 6-digit code and returns a signed challenge token
api/verify-code.js   POST: checks the code and returns a signed "verified" token (valid 1 hour)
api/switch.js    POST: changes the assessment or level during the test: new paper, same start time
api/start.js     POST: takes the verified token plus the chosen assessment and level, creates a paper and returns a signed token plus questions (without answers)
api/submit.js    POST: verifies the token, grades, emails the result via Mailgun, returns an encrypted result file
api/admin.js     POST: opens a result file for the hiring team (used by admin.html)
api/schedule.js  POST: loads and saves the exam schedule (used by admin.html)
lib/bank.enc     Python question bank with answers, encrypted with TOKEN_SECRET (server only)
lib/bank.js      decrypts and loads lib/bank.enc
lib/bank-cpp.enc C++ question bank with answers and levels, encrypted with TOKEN_SECRET (server only)
lib/bank-cpp.js  decrypts and loads lib/bank-cpp.enc
lib/bank-android.enc Android/Kotlin Embedded (mid-level) question bank, encrypted with TOKEN_SECRET (server only)
lib/bank-android.js  decrypts and loads lib/bank-android.enc
lib/bank-crypto.js  bank encryption (AES-256-GCM)
scripts/bank.js  decrypt / encrypt / check / rekey the banks: `npm run bank:*`
lib/paper.js     assessments and levels, paper builder, token signing, grading
lib/verify-email.js  stateless code generation and checking
lib/schedule.js      exam schedule: one entry per candidate (email, assessment, slot start; Asia/Colombo)
lib/store.js         Vercel Blob storage (private blobs): where the schedule edited on the admin page is saved
lib/admin-auth.js    admin password check shared by api/admin.js and api/schedule.js
lib/email-check.js   typo, domain (DNS) and optional Mailgun mailbox checks
lib/mail.js      Mailgun sender (with retries)
lib/receipt.js   encrypts and opens result files
lib/report.js    builds the result report (email and admin view)
public/index.html  candidate UI
public/admin.html  admin page for the hiring team: exam schedule editor and result viewer
scripts/selftest.js  local test: `npm test`
scripts/schedule-test.js  exam schedule test (runs without the real TOKEN_SECRET): `npm run test:schedule`
```

## 1. Set up Mailgun (free)

1. Sign up at https://www.mailgun.com/ (the free plan allows about 100 emails a day).
2. **Sending → Domains**: on the free plan you get a sandbox domain (`sandboxXXXX.mailgun.org`).
   - A sandbox domain can only email **authorized recipients**. Add your hiring inbox under the sandbox domain's *Authorized Recipients*, and accept the confirmation email that Mailgun sends to it.
   - To send from your own domain (e.g. `mg.inivosglobal.com`), add it in Mailgun and create the DNS records it shows (SPF, DKIM, MX). Then use that domain instead.
3. **API Security → API keys**: create a key and copy it. Note whether your account is in the **US or EU** region.

## 2. Deploy to Vercel (free)

**Option A: GitHub (recommended)**
1. Push this folder to a GitHub repository (private is fine).
2. At https://vercel.com/new, import the repository. Framework preset: **Other**. Leave the build settings empty.
3. Before you click Deploy, add the environment variables below.

**Option B: Vercel CLI**
```bash
npm i -g vercel
cd python-developer-assessment
vercel            # first run links or creates the project
# add the env vars (vercel env add NAME production), then:
vercel --prod
```

### Environment variables (Project → Settings → Environment Variables)

| Name | Example | Notes |
|---|---|---|
| `MAILGUN_API_KEY` | `key-…` | Required. Your Mailgun private API key. |
| `MAILGUN_DOMAIN` | `sandbox123.mailgun.org` | Required. |
| `MAILGUN_REGION` | `us` or `eu` | Defaults to `us`. |
| `RESULTS_TO` | `hiring@inivosglobal.com` | Required. Comma-separate for several addresses. On a sandbox domain each address must be an authorized recipient. |
| `RESULTS_FROM` | `Python Assessment <postmaster@sandbox123.mailgun.org>` | Optional. |
| `TOKEN_SECRET` | 32+ random characters | Required. Generate one with `openssl rand -hex 32`. |
| `RESULTS_TIMEZONE` | `Asia/Colombo` | Time zone for the start and finish times in the email. |
| `SHOW_SCORE_TO_CANDIDATE` | `true` / `false` | Whether the candidate sees their score after submitting. |
| `ADMIN_PASSWORD` | 16+ random characters | Turns on the admin page at `/admin.html` (exam schedule editor and result viewer). Leave unset to keep it off. Generate one with `openssl rand -base64 18`. |
| `EMAIL_VERIFICATION` | `on` / `off` | Defaults to `on`. Candidates must confirm their email with a code before starting. Set `off` to go back to name-only. |

| `EMAIL_DOMAIN_CHECK` | `on` / `off` | Defaults to `on`. Rejects addresses whose domain doesn't exist or can't receive email. |
| `BLOB_READ_WRITE_TOKEN` | set by Vercel | Storage for the exam schedule. Added automatically when you connect a **Blob** store to the project. Without it the schedule is off and the editor is read-only. |
| `MAILGUN_VALIDATION` | `on` / `off` | Defaults to `off`. Also asks Mailgun's Email Validation API whether the mailbox exists. Uses `MAILGUN_API_KEY`; validation is usually a paid Mailgun feature. If it's unavailable, candidates are let through and `MAILGUN VALIDATION UNAVAILABLE` is logged. |

> **Email verification and the Mailgun sandbox:** a sandbox domain only delivers to *authorized recipients*, so candidates won't receive their codes. For real use, send from your own verified domain (see step 1). For a quick sandbox trial, add the test candidate's address as an authorized recipient, or set `EMAIL_VERIFICATION=off`.

Redeploy after you change any variable.

## 3. Test it

- Open the deployed URL, enter a test name and your email, enter the code you receive, choose an assessment (and a level for C++), then submit. The email should arrive within a minute (check spam the first time).
- If the email fails, the candidate is told to contact you, and the full result text is printed in **Vercel → Project → Logs** (search for `EMAIL FAILED`), so nothing is lost.

## 4. When a result email doesn't arrive

No database is used, so results are recovered from one of these, in order:

1. **Vercel logs** (Project → Logs). Search for the candidate's name. Every submission writes `SUBMIT RECEIVED`, then `RESULT EMAILED … mailgun_id=…` or `EMAIL FAILED … error=…`.
   - `RESULT EMAILED`: Mailgun accepted it. Search Mailgun → **Logs** for that id to see whether it was delivered, bounced or is waiting.
   - `EMAIL FAILED`: the error says why (e.g. `401` wrong key or region, `403`/`400` sandbox recipient not authorised). The full result and a `RESULT FILE: PDA1.…` line follow it.
   - No `SUBMIT RECEIVED` at all: the submission never reached the server (the candidate closed the page, or lost their connection).
   - Vercel keeps these logs only for a short time on the Hobby plan (about an hour), so check soon or use option 2.
2. **The candidate's result file.** After submitting, every candidate can download an encrypted result file, and is asked to send it to you if the email fails. Open it at `https://<your-site>/admin.html` with `ADMIN_PASSWORD` to see the full report, download it, or email it to `RESULTS_TO` again. You can also paste a `RESULT FILE: PDA1.…` line from the logs there.

The result file is encrypted with a key derived from `TOKEN_SECRET` (AES-256-GCM), so candidates can't read the answers or change their score, and only a deployment with the same `TOKEN_SECRET` can open it. If you change `TOKEN_SECRET`, older result files can no longer be opened.

Failed Mailgun requests are retried automatically (up to 3 attempts) when the cause is temporary: network errors, timeouts, rate limits or Mailgun server errors. Configuration errors are not retried.

The admin page has one password and no account lockout. Use a long random password, and consider adding `/api/admin` and `/api/schedule` to your Vercel Firewall rate-limit rule, e.g. `^/api/(verify-email|start|admin|schedule)$`.
- Locally: `TOKEN_SECRET=… npm test` checks 1,000 generated Python papers, 1,000 Android/Kotlin papers and 1,000 C++ papers per level (including the 60/20/20 level mix), makes sure no answers reach the browser, confirms the email code is enforced, and confirms tampered tokens are rejected (Mailgun is stubbed).

## Notes and limits

- Free-text scores are keyword-based estimates (0–2 in 0.5 steps). The email shows each answer, the key points found and the model answer, so a marker can adjust the score.
- How verification works without a database: the code is never stored. `/api/verify-email` returns a challenge token signed with `TOKEN_SECRET` that holds the name, email, a 15-minute expiry and an HMAC of the code. `/api/verify-code` recomputes the HMAC from the code the candidate types and returns a signed "verified" token, which `/api/start` accepts with the chosen assessment and level. The test token then carries the verified email, the assessment, the level and the paper seed, so none of them can be swapped later.
- How the email checks work: no check can prove a mailbox exists except delivering to it, so the 6-digit code stays the final proof. The checks before it stop obvious mistakes: a typo prompt the candidate can override ("No, use what I typed"), a DNS lookup that the domain has mail servers (MX records, or an address record as the standard fallback), and optionally Mailgun's validation, which checks the mailbox itself. If DNS or Mailgun is down or slow, the candidate is let through rather than blocked.
- To see the checks working, open **Vercel → Project → Logs** and search for `EMAIL CHECK`. Each code request writes one line, for example `EMAIL CHECK result=rejected reason=domain address=j***@nosuch.com typo=none dns=no-domain mailgun=off`. The address is masked; `dns` is `ok`, `no-domain`, `no-mail` or `unknown` (lookup failed, candidate let through); `mailgun` is `off`, the Mailgun result (`deliverable`, `undeliverable`, …) or `unavailable`.
- Because nothing is stored, the server can't count wrong guesses or rate-limit code requests per address. The 15-minute expiry and 1-in-a-million code keep guessing impractical; if you see abuse, add Vercel's Firewall rate limiting on `/api/verify-email`, `/api/verify-code` and `/api/start`.
- With no database there's no single-use enforcement. A candidate could restart and get a new paper, but each attempt is emailed with its own timestamps, so restarts are visible.
- To edit questions, see **Editing the question bank** below. Each module needs at least 3 multiple-choice and 1 free-text question. Every C++ question needs `lv: "beginner" | "intermediate" | "advanced" | "expert"`, and the C++ bank must be able to build papers at every level (`bank:encrypt` checks this).

## Scheduling who can take the test, and when

You can limit the test to invited candidates. Each **entry** is one candidate: their email, the assessment they take, and when their slot starts. The slot lasts exactly as long as the assessment:

| Assessment | Slot length |
|---|---|
| Python Developer | 30 minutes |
| Android/Kotlin Embedded Developer | 45 minutes |
| C++ Developer, Beginner | 30 minutes |
| C++ Developer, Intermediate | 45 minutes |
| C++ Developer, Advanced | 60 minutes |

All times are **Sri Lanka time (Asia/Colombo, UTC+05:30)**, whatever time zone the server or your computer is in. The lengths are set in `lib/paper.js` (`DURATION_MIN`), and the 5-minute extension in `GRACE_MS`.

The schedule is managed on the admin page. **One-time setup:**
1. Set `ADMIN_PASSWORD` (see the environment variables above).
2. In Vercel, open the project's **Storage** tab, choose **Create** → **Blob**, and connect the store to this project (all environments). This adds `BLOB_READ_WRITE_TOKEN`. Blob is included in the free Hobby plan.
3. Redeploy.

Then open `https://<your-site>/admin.html`, sign in, and use the **Exam schedule** tab:

- **+ Add candidate**, then enter the email, an optional name (for your reference), the assessment and the start date and time. The end time is shown for you.
- Each entry shows whether its slot is **Upcoming**, **Open now** or **Ended**. **Duplicate** copies the assessment and time for another candidate. Use **Find** to look up an email or name, and **Hide ended slots** to tidy the list.
- A candidate can have more than one entry (for a retake), but their slots can't overlap.
- **Only scheduled candidates can take the test** switches the schedule on or off without losing the entries. When it's off, anyone who verifies their email can take the test, choosing their own assessment, timed from when they start.
- **Save schedule** applies it at once; no redeploy is needed. Problems are pointed out before saving (a missing or invalid email, no assessment, overlapping slots).
- If two people edit at the same time, the second save is refused rather than overwriting the first. Use **Discard changes** to load the latest version and redo your edits.

Until storage is set up, or before the first save, the schedule is off and without storage the tab is read-only.

### How it works

- **Only listed candidates get in.** Anyone else is told their address isn't registered, and no code is emailed to them.
- **Only inside the slot.** A candidate can request a code, enter it and start from the slot's start up to (not including) its end. Before the slot they're told which assessment is scheduled and when; after it, that it has ended. The check runs again at each step, so a code requested at 09:58 can't be used to start at 10:01.
- **The assessment is fixed.** After entering the code the candidate sees their assessment, slot and time left, and just presses **Start test**. They can't choose or switch assessments.
- **Full time from Start.** The slot only decides when the candidate can start. Once they press Start test they get the assessment's full time, even if they start near the end of the slot, then the 5 extra minutes and the time-up prompt. The result email shows the scheduled slot, the time limit, whether the extension was used, and whether the test was submitted from the time-up prompt.
- The slot, assessment and deadline are signed into the test token, so the browser can't change them.
- The schedule needs email verification: with the schedule on and `EMAIL_VERIFICATION=off`, no test can be started.
- **It fails closed.** If the schedule is invalid or the storage can't be reached, **nobody** can start, and the Vercel logs show `EXAM SCHEDULE INVALID` with the problem (the admin page shows it too).
- Logs: refusals are `SCHEDULE DENIED step=… reason=not-listed|early|ended|config email=…`; saves on the admin page are `SCHEDULE SAVED enabled=… entries=…`. `SUBMIT RECEIVED` lines add `overtime=…s` (and `LATE`) when a test is submitted after its time limit, and `auto` when the page submitted it.
- **Storage details.** The schedule is one small private blob, `settings/exam-schedule.json`; it can't be opened by URL without the store's token. Reads skip the CDN cache, so a save takes effect at once. To stay well inside the Hobby plan's monthly Blob allowance, each server instance reuses a schedule it has read for up to 30 seconds when checking candidates; the admin page always reads it fresh. A save is refused (rather than overwriting) if the blob changed since the editor loaded it. Check **Storage → your Blob store → Usage** in Vercel now and then: on Hobby, if a monthly limit is exceeded Blob stops working until the period resets, and while the schedule can't be read nobody can start the test.
- `npm run test:schedule` tests the schedule, the editor's API and the storage (with Vercel Blob stubbed); it doesn't need the real `TOKEN_SECRET`.

## Editing the question bank

There is one encrypted bank per assessment: `lib/bank.enc` (Python), `lib/bank-cpp.enc` (C++) and `lib/bank-android.enc` (Android/Kotlin). The questions, answers and marking keys are committed only in these files, encrypted with AES-256-GCM using a key derived from `TOKEN_SECRET`. Without the secret, the banks can't be read, and any change made without it is rejected: the app won't start a test with a tampered bank.

**One-time setup:** if `lib/bank.js` still holds the plaintext questions, run `TOKEN_SECRET=<the deployment's value> node scripts/bank.js migrate`. It writes `lib/bank.enc` and replaces `lib/bank.js` with the loader. Commit both.

Python bank:

```bash
TOKEN_SECRET=<the deployment's value> npm run bank:decrypt   # writes lib/bank.source.js (plaintext, gitignored)
# edit lib/bank.source.js
TOKEN_SECRET=<the deployment's value> npm run bank:encrypt   # validates it and rewrites lib/bank.enc
rm lib/bank.source.js                                        # commit only lib/bank.enc
```

C++ bank: the same commands with `-- cpp`, working on `lib/bank-cpp.source.js` and `lib/bank-cpp.enc`.

```bash
TOKEN_SECRET=<the deployment's value> npm run bank:decrypt -- cpp
```

```bash
TOKEN_SECRET=<the deployment's value> npm run bank:encrypt -- cpp
```

Android/Kotlin bank: the same commands with `-- android`, working on `lib/bank-android.source.js` and `lib/bank-android.enc`.

```bash
TOKEN_SECRET=<the deployment's value> npm run bank:decrypt -- android
```

```bash
TOKEN_SECRET=<the deployment's value> npm run bank:encrypt -- android
```

- `npm run bank:check` confirms all banks open with your secret and are valid.
- `lib/*.source.js` is listed in `.gitignore` and `.vercelignore`, so the plaintext is never committed or uploaded.
- **Changing `TOKEN_SECRET`:** re-encrypt the banks first, or the app won't start: `TOKEN_SECRET=<old> node scripts/bank.js rekey <new>` (re-encrypts all banks), commit, then change the variable in Vercel.
- `npm test` needs the real `TOKEN_SECRET` too, because it loads the banks.
