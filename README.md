# BigONotebook

Timed class quizzes with a student site and an admin dashboard. Built with Node.js, Express and MongoDB, with a plain HTML/CSS/JS front end.

- **Students** sign in with their roll number, take scheduled, timed tests, see their score and their hall's leaderboard, and read the class notes.
- **Admins** write question papers, schedule tests, decide which paper each student gets, and analyse the results.

## Features

**Students**
- Sign in with a roll number and the student's own password. Only students the teacher has added (Admin → Students) can sign in; an unknown roll number is refused and shows up in Activity as "Not registered".
- Passwords: the import can give new students a temporary password. A student without their own password (a temporary one, or one from before own passwords, who signs in with the class password `STUDENT_PASSWORD`) must choose their own before anything else, even if already signed in. Admin → a student → Password resets it to a temporary one. Stored as scrypt hashes (`students.pw`), never in plain text. Students can change theirs at `#/password`.
- The home page shows upcoming tests with a live countdown, their topics, the duration and the number of questions. Questions stay hidden until the student presses Start.
- Tests are timed:
  - The timer starts on Start and the server enforces it.
  - Answers save as the student picks them.
  - The test submits automatically when time runs out, even if the tab was closed.
  - A test can require full screen. Leaving full screen submits it.
- The score and leaderboard update in real time. The answers and explanations unlock when the test window closes, so nobody can share them while others are still writing.
- Missed tests can still be taken later. These attempts are marked late.
- Leaderboards are separate for each hall: overall and for each test. They show names only, never roll numbers. The **Sheets** board is one board for all halls together: distinct sheet problems ticked (a problem in two sheets counts once). The **Overall** board is also all halls together: one point for each right answer in a test, practice question done, quiz point and sheet problem ticked.
- **Sheets:** the Interview 250 and Interview 300 problem lists by pattern, with the student's own ticks, stars and notes (shared between the two).
- **Notes:** class notes by level and topic, with highlighted code, copy buttons, a section list and a full-screen reading mode.
- **Profile:** a streak (days in a row with something done) and a year calendar like GitHub's, one square a day, darker for more done (sheet problems and practice questions ticked, quizzes and tests taken). Also test scores, numbers at a glance with ranks, then sheets, practice and quizzes, each as a summary beside a list you page through (‹ ›), with recent activity next to the sheets.

**Admin**
- **Tests:**
  - Schedule a test with its own name, a date, start time and duration. The same question paper can be reused in many tests.
  - Add one or more question papers and choose who gets each one, hall by hall: a whole hall, a hall's groups, individual students, or "everyone else". A student gets the paper picked for them by name first, then their group's, then their hall's, then "everyone else".
  - A paper can **jumble the question order**: same questions, a different fixed order.
- **Analysis for each test:** the most-missed questions with how many picked each option, accuracy by topic, by position in the paper and by time into the test, time per question, and how each student's attempt ended. Exports to CSV.
- **Question bank:** an editor with code blocks, 2–6 options, explanations and topics. Editing a paper re-marks existing attempts.
- **Daily results:** what every student scored on a given day, plus a 14-day grid. Both export to CSV.
- **Leaderboards** by hall and test, showing the students who took part.
- **Students:** grouped by hall. Import a roster, change a student's group or hall, and **view the site as any student** (read-only).
- **Groups:** hall by hall: each hall has its own Group A, B, C…; drag students between them, add a group, or split a hall evenly. Students can only be in a group of their own hall.
- **Notes:** the same notes students see.
- **Sheets:** pattern-wise problem lists: **Interview 250** and **Interview 300** (everyone; 300 = the 250 plus 50 extended problems) and the **SDE Sheet** (904 problems, admins only). Progress is per problem, so ticking it in one sheet ticks it in all. Topics, subtopics and patterns open and close; each problem links straight to LeetCode, CSES or GFG. Tick problems solved, star them, add notes (your own, saved to your account); search, filter by level, platform and status; export to CSV.

**Design:** a clean, flat look with light and dark modes (it follows the device setting until changed). Works on desktop and phone, and the left menu can be collapsed.

## Performance and reliability

- **Caching:** tests, quizzes, groups and student records are kept in server memory and cleared on every admin change. A student page needs a single database read.
- **Leaderboards:** computed at most every 10 seconds, and recomputed straight away after each submission.
- **Static files:** CSS and JS are compressed once at startup (brotli or gzip) and carry a content hash in their URL. Browsers cache them for a year and download them again only after a deploy changes them.
- **Atomic attempts:**
  - Each saved answer is one conditional write that also checks the deadline.
  - Submitting first locks the attempt in a single operation (`started -> grading`). This blocks any further answer saves and returns the final answers, so every answer is either counted or rejected, never lost.
  - Many simultaneous starts or submits produce exactly one attempt, graded once.
- **Safe admin edits:** saving a quiz or test is rejected with a 409 if someone else saved it after it was loaded. Nothing is silently overwritten.
- **Startup:** the server retries the MongoDB connection until it succeeds, instead of crashing.

## Run locally

Requirements: Node.js 20 or newer, and a MongoDB database (Atlas or local).

```bash
npm install
# create a .env file (see below)
npm start
```

- Student site: http://localhost:3000
- Admin: http://localhost:3000/admin
- Health check: http://localhost:3000/api/health returns 200 with `{"ok":true,"db":"up"}`, or 503 if the database is unreachable. Point an uptime monitor or cron ping at it.

### Environment variables (`.env`)

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | MongoDB connection string |
| `DB_NAME` | Database name (default `daily_quiz`) |
| `PORT` | HTTP port (default `3000`) |
| `QUIZ_TZ` | Time zone for test times (default `Asia/Kolkata`) |
| `STUDENT_PASSWORD` | Shared password students enter with their roll number (default `notebook`) |
| `ADMIN_EMAIL` | Admin sign-in email |
| `ADMIN_PASSWORD` | Admin sign-in password |
| `ADMINS` | Optional extra admins, as `email:password,email:password` |
| `ADMIN_SECRET` | Long random string that signs admin sessions |
| `GEMINI_KEYS` | BigO Assistant: Gemini API keys, comma-separated. Google counts free-tier limits per project, so make each key in a different Google Cloud project. Without keys the assistant says it is not set up. |
| `GEMINI_MODELS` | Optional. Models to try in order (default `gemini-flash-latest,gemini-flash-lite-latest`) |
| `ASSISTANT_DAILY_LIMIT` | Optional. BigO Assistant questions per student per day (default `25`). Admins have no daily or monthly cap. |
| `ASSISTANT_MONTHLY_LIMIT` | Optional. BigO Assistant questions per student per month (default `300`) |

## Project layout

```
server.js        Express API, scheduling, timing and marking
assistant.js     BigO Assistant: Gemini key rotation and streaming (the chat panel is public/chat.js)
ai-index.js      BigO Assistant: section index of public/notes, so each question sends only the matching parts of a page
public/          Front end: index.html (students), admin.html, styles.css, common.js, app.js, admin.js
quizzes/         Starter quizzes, added to the database once on first run
sheet/           Problem sheets (interview-250.json and interview-300.json for everyone, sde.json for admins). Not public files: only the sheets API sends them. Add a sheet: put its JSON here and list it in SHEETS in server.js
```

## Data model (MongoDB)

| Collection | Contents |
|---|---|
| `students` | `roll` (unique), `name`, `set` (the group) |
| `sets` | Groups: `_id`, `name`, `order`, `hall` (each group belongs to one hall; older groups got the hall most of their students are in) |
| `quizzes` | `title`, `description`, `topics`, `duration`, `questions[]` |
| `tests` | `date`, `start`, `duration`, `papers[{ quizId, everyone, sets[], rolls[], shuffle }]` |
| `attempts` | `roll`, `quizId`, `status`, `startedAt`, `deadline`, `order`, `byQ`, `score`, `total`, `secs`, `auto` |
| `ai_usage` | BigO Assistant questions per student: `_id` (roll), `day`, `dayN`, `month`, `monthN` (only counts, never the questions) |
| `ai_chats` | Saved BigO Assistant chats (History in the chat box): `_id`, `owner` (`s:ROLL` or `a:email`), `title`, `msgs` (questions and answers), `n`, `createdAt`, `updatedAt`. Each person sees only their own; up to 50 per person; removed after 90 days untouched, and when the student is deleted. A chat holds at most 15 questions |
| `sheet_marks` | Own progress on sheet problems: `_id` (`s:ROLL` or `a:email`), `owner`, `m` (`{ "<problem key, e.g. lc:two-sum>": { d: solved at, s: starred, t: note } }`), `at`. Keyed by problem, so a tick in one sheet shows in every sheet with that problem. Removed with the student |
| `days` | What a student did each day (QUIZ_TZ), for the streak and the calendar: `_id` (`ROLL:YYYY-MM-DD`), `roll`, `day`, `sh` (sheet problem keys ticked), `pr` (practice questions marked), `qz` (notes quizzes taken), `at`. Unticking the same day takes it off. Tests come from `attempts`; days from before this log are filled in from dated ticks, quizzes and the last practice mark |
| `usage` | Time on the site per student per day: `_id` (`ROLL:YYYY-MM-DD`), `roll`, `day`, `secs`, `by` (seconds per section: notes, practice, articles, test, …). Counted by the student's page only while the tab is visible, in front and in use (2 minutes with no input stops it); the server never adds more than the real time since the student's last check-in |
