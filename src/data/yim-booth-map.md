# YIM booth submission → hall floor map

Source: [`yim-booth-submissions.json`](yim-booth-submissions.json), plus [`booth-overrides.json`](booth-overrides.json)
(booth 11 from Plan International's own 6-country sheet, and quiz answer keys).
Apply with: `node scripts/apply-yim-booth-submissions.mjs`

Hall booth numbers (posters / pitches / layout) stay fixed. Spreadsheet row ids differ.

| Hall | Project (after fill) | Upload id |
| ---: | --- | ---: |
| 1 | D-Kawach | 5 |
| 2 | Voice 4 Change | 9 |
| 3 | STEPS and RESPOND | 7 |
| 4 | ScreenSafe Stories | 18 |
| 5 | Her Life, Her Choice | 8 |
| 6 | Eco-Scouts | 23 |
| 7 | Secure Shield | 2 |
| 8 | GOOD for a Sustainable Future | 19 |
| 9 | Gain Line | 17 |
| 10 | SAFE SCAN / Project SAFE | 12 |
| 11 | Plan International: Youth in Action for Safe Spaces for Every Child | (overrides) |
| 14 | PAUSE | 11 |
| 15 | Balmanch | 15 |
| 16 | Safe Together | 22 |
| 17 | Hands Off, Hearts On | 21 |
| 18 | RED ANT | 1 |
| 19 | YOUNG Hands | 10 |
| 20 | Positive Discipline Champions | 20 |
| 21 | Empower Chatbot | 3 |
| 22 | Time to Play | 4 |
| 23 | Children for Change (C4C) | 13 |
| 24 | Restless Development / Global Youth-Led Movement on EVAC | 16 |

Booth 8: the client's "Final Tracking" sheet still lists "Mica to Microphones / Child-led Advocacy" there, but
the booth's backwall print and its live pitch (17 Nov) are GOOD for a Sustainable Future (Children of India
Foundation / TdH-NL, Karnataka), so the hall follows those.

Booth 11 gathers Plan International's country teams: Nepal (SLAS), Philippines (HerScreen), Jordan (Edmajni |
KULNA) and Bangladesh (ChildVoice, upload id 6). Indonesia's entry is Voice 4 Change, which has booth 2.

Still placeholders (no submission or assets yet): hall **12** (SAFE Steps) and **13** (Zero Harm Tracker).
Orphan upload row (not applied): 14 Climate-Smart Home Gardening.

## Quiz answer keys

`booth-overrides.json` marks each quiz `answerSource`: `team` (the team marked the answers: booths 7, 11) or
`inferred` (questions without a key; the answers follow from the team's own summary: booths 2, 16, 18, 21, 23,
24). Confirm the inferred ones with the teams when possible.

## Logos, posters and photos

`python scripts/build_booth_media.py ["<For the booths folder>"] [--only 7,21]` turns the teams' Drive downloads
into `public/booths/media/<NN>/` (WebP, metadata stripped) and `src/data/boothMedia.json`, and keeps `logo` and
`images` in `booths.json` in step. The curated picks per booth are in the script's `BOOTHS` table.
No team folder yet for booths 8, 12, 13, 14, 16 and 17; booths 6 and 15 have partner logos but no team logo
(Balmanch sent its logo as a PDF only).
