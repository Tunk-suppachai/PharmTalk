# PharmTalk: English Speaking Practice with Simulated Patients

> **v1 with NU Pharmacy CI.** This is the first version of PharmTalk (browser voice, no cloud voice) with a new look based on the faculty logo and mascot. Only `public/index.html`, `public/style.css` and the pictures in `public/img/` changed. The app logic (`public/app.js`, `server.js`, `cases.js`) is the same as the original v1. Preview the screens without a server or API key by opening the site with `?demo=1` at the end of the address.

PharmTalk is a web platform where Thai pharmacy students practise **speaking English** with AI-simulated patients at a community pharmacy counter. Students talk into the microphone, the patient answers out loud, and when the student ends the consultation they get a scored report:

- **History taking, prescribing medicine and giving advice**: Table 1 criteria (Luna 52 points, Minho/Soojin 46 points)
- **English communication skills**: 6 skills × 3 points = 18 points (vocabulary, grammar, fluency, listening comprehension, organizing thoughts, adaptability). Pronunciation is not assessed.
- Strengths, areas for improvement, a comment for every item (in English or Thai), and the transcript

Cases (from *All Prompts by AE & AOM*):

| Case | Patient | Opening line |
|---|---|---|
| Allergic rhinitis | Luna, 30, buying Nasolin P.L. | "I'd like to buy Nasolin P.L." |
| Acute pharyngitis | Soojin, mother of Minho (5 y) | "I'd like to buy the medicine that helps relieve sore throat." |

## How it works

```
Student's browser                         Your server (server.js)                Claude API
─────────────────                         ───────────────────────                ──────────
Mic → speech-to-text (browser) ──text──▶  /api/chat  + patient prompt   ──────▶  patient reply
Patient voice ◀── text-to-speech ◀─────── reply
"End & get feedback" ──transcript──────▶  /api/feedback + rubric         ──────▶  JSON scores
Score report ◀─────────────────────────── totals computed on the server (always add up correctly)
```

- Speech recognition and the patient's voice use the browser's built-in Web Speech API, so they cost nothing. Works in **Chrome, Edge and Safari** (desktop, Android, iPhone). Firefox does not support voice input, but students can type there instead.
- The API key stays on the server and students never see it.
- Item names, maximum scores and totals come from `cases.js`. The AI only chooses each score (0–2 or 0–3) and writes the comments, so totals always add up correctly and every item is always present.

## Files

| File | What it is |
|---|---|
| `cases.js` | **Edit this.** Patient prompts, case facts, Table 1 rubric items and the English communication rubric |
| `server.js` | Web server and Claude calls |
| `public/` | The student web app (HTML/CSS/JS) |

## Deploy (Render.com, about 10 minutes)

1. Get an API key at <https://console.anthropic.com> and add credit.
2. Put this folder in a GitHub repository.
3. On <https://render.com>: **New → Web Service**, then pick the repo.
   - Build command: `npm install`
   - Start command: `npm start`
4. Under **Environment**, add:
   - `ANTHROPIC_API_KEY`: your key
   - `ACCESS_CODE`: a class code, e.g. `PHARM2026` (recommended, so only your students can use it and spend credit)
5. Deploy and share the `https://….onrender.com` link with students.

Any Node.js 20+ host works the same way (Railway, Fly.io, a university server). It must be served over **https**, because browsers only allow the microphone on secure sites (or on localhost).

### Run on your own computer

```bash
npm install
```
```bash
ANTHROPIC_API_KEY=sk-ant-... ACCESS_CODE=PHARM2026 npm start
```
Then open <http://localhost:3000>. To preview the interface without a key, open <http://localhost:3000/?demo=1>, which uses canned replies.

## Collect results in a Google Sheet (optional)

1. Create a Google Sheet, then go to **Extensions → Apps Script** and paste:
   ```js
   function doPost(e) {
     const d = JSON.parse(e.postData.contents);
     const sh = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
     if (sh.getLastRow() === 0) sh.appendRow(["Time","Name","Student ID","Case","History","History max","English","English max","Minutes","Strengths","Improvements","Transcript"]);
     sh.appendRow([d.timestamp, d.student.name, d.student.id, d.caseTitle, d.historyTotal, d.historyMax,
       d.englishTotal, d.englishMax, Math.round((d.durationSeconds||0)/60),
       d.strengths.join("\n"), d.improvements.join("\n"), d.transcript]);
     return ContentService.createTextOutput("ok");
   }
   ```
2. **Deploy → New deployment → Web app**, set Execute as **Me** and Who has access to **Anyone**, then copy the URL.
3. Set `RESULTS_WEBHOOK_URL` to that URL on your server. Each completed feedback now adds a row.

## Cost and model

Both the patient and the scorer use **Claude Opus 5.5** (`claude-opus-5-5`). The patient runs at low effort so replies come back quickly. To make patient replies faster and cheaper, set `PATIENT_MODEL=claude-haiku-5-5`, but test that Haiku still follows the "answer little by little" rule well enough. A typical 10-minute session is roughly 20–30 short patient calls plus one feedback call.

## Notes for the teaching team

- **English communication criteria**: the 6 skills and their 0–3 descriptions are in `ENGLISH_ITEMS` in `cases.js`. Pronunciation is deliberately left out because the platform only receives the speech-recognition text, not the audio. The scorer is told not to count obvious speech-recognition errors as grammar or vocabulary mistakes.
- **Luna's duration**: the original prompt says both "3 days ago" and "has had symptoms for 4 days". The app uses **3 days**. Change it in `cases.js` if you prefer otherwise.
- **Minho's hand-washing** ("sometimes doesn't like to wash his hands") appears in the Table 1 factors but not in the case text. It has been added to Soojin's facts so students can earn that factor.
- **Throat examination (Minho)**: if the student asks to look at his throat, the findings appear on screen as an "You observe" card and are not read aloud.
- The old "start" and "Feedback" keywords are replaced by buttons. Typing "feedback" in the chat does not end the role-play.
