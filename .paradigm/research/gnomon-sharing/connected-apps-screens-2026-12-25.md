# Connected apps: the screens

Luna, 2026-12-25. For the builder of steps 4a and 4b, then Mika's review. It carries out section 4 of `app-key-design-2026-12-25.md`; where that file's "Changes from Aegis's re-check" differs, the re-check wins.

- **Mock:** `connected-apps-screens-2026-12-25.html`, next to this file. It loads the real `styles.css`. Add `#night` for night and `#night,C` for one section (A to G, or L for limits). New styles are its `ca-*` block; the `m-*` block is page furniture, so leave it behind.
- **Record:** `.atelier/sessions/2026-12-25-gnomon-connected-apps/`.
- **Governing system:** `.atelier/systems/gnomon/`.
- **Example names** are invented. The screens never name a real app: the copy says "the other app", because any app may connect.

## 1. What the screens need that the contract lacks

Found while drawing, in `packages/gnomon-contracts/src/app.ts` as it stood today. **Settle these before the founder signs step 1**, because adding them later moves `clientApiId` again.

| # | Missing | Needed by | Suggested |
|---|---|---|---|
| 1 | A way for the page to read the view one app receives. There are four `request.app.*` asks and none reads it | E, all of it | A human-only read, `{appId}`, answered by the same code as `view {}` |
| 2 | The repo behind each project in that answer, and the hidden projects. The app's view has aliases only | Hide, Show and the names keys in E | Beside the view and never inside it: `projects: [{alias?, repoKey, label, shown, names}]`, and for each session its title and branch even when they are not sent |
| 3 | Why the last pairing ended. `pairing` just becomes null | B: "stopped after 5 tries" looks the same as a timeout | `status.apps.lastPairing {at, why}` with `expired`, `cancelled`, `declined`, `failed`, `tries`, `connected` |
| 4 | Whether the app's team is Gnomon's own | C | A fact in the card's hashed detail, decided by the kernel |

One value to avoid: `pairLife` allows both `until-disconnected` and `never`. A person can't tell them apart, so the screens only ever write days or `until-disconnected`.

## 2. Main decisions

| Decision | Why | Rejected |
|---|---|---|
| "Connect an app" starts the wait at once, with the two choices shown during it | Keeps the approved three presses. A separate Start key would make four | Choices first, then Start |
| The card is drawn in Settings where the wait was, as well as in the stack | Settings covers the stack. "Decide in the stack" would be a fourth press | The usual "card waiting" line |
| The card's title is the question, "Does the other app show this code?" | The comparison is the decision | "Connect com.example.tideboard?", which invites a yes |
| The code is 34px, the only text outside the four type steps | The founder approved "the code, large"; at 17px it reads as one more line | 17px. To go back, change `--ca-fs-code` |
| "Not now" comes first, where Allow sits on every other card. Neither key is filled | A reflex press lands on the safe key, at no cost in presses | Typing the code, a tick box, a forced delay, holding the key |
| The accept key says "The codes match · password" | Pressing it states what you checked, and it names the cost | "Accept" |
| In E the live list is the control: Hide sits on the project | You act where you see the problem | A separate list of projects with two switches each |
| Two shared settings show; 22 sit in four lines that read their own values | Rare settings stay readable without opening | One long list; a settings page of its own |
| Apps are ruled rows named by their full verified identifier, last part bold | An app chooses its own display name, so it can't be trusted | A shortened name, an icon, cards |
| The strip in the small window keeps its place and height after the first press | If it vanished, Deny would move under the pointer | A strip that disappears; dimming the text |

**The device.** The graduated edge, already on the board's tool rail, laid flat. It appears twice: under the code, and as the time left. Nowhere else in this feature.

## 3. Build map

| Piece | Reuse | New |
|---|---|---|
| Section | `sectionEl`, `.settings-sec`; `SectionId` `connected-apps`, after `mcp-servers`; owner "· kernel-owned" | `ui/apps-panel.ts`, `core/apps.ts`, and its own press path like `mcp:` (say `app:`) |
| Wait | `.set-form`, `.seg`, `.sf-keys`, `.sf-result` | `.ca-wait`, `.ca-wait-r` |
| Card | `.card`, `.card-head`, `.fam`, `.chip`, `.card-keys`, `.key-words`, `.lt-presence`, `.content-hash` | `.ca-pair`, `.ca-code`, `.ca-facts`, `.ca-warn` |
| App row, live list | `.key.quiet`, `.meta` | `.ca-app`, `.ca-open`, `.ca-proj`, `.ca-ses`, `.ca-mine` |
| Limits | `.seg`, `.field`, `.key.quiet.in-text` | `.ca-grp`, `.ca-set`, `.ca-ask` |
| Small window | `.chead`, `.pinned`, `.composer`, the transcript | `.ca-win`, `.ca-hold` |

- **Tokens:** colours, 2px spacing, radius 3 and the four type steps are the system's. The one addition is `--ca-fs-code: 34px`.
- **Colour:** amber (`--warn-ink`) with ◆ for the development build, the refused program, too many tries and warned values. Everything else is ink. No project hue anywhere in this section: the app doesn't receive one.
- **Widths:** the sheet is 720 at most. The card is 520 at most in the sheet and fits the stack at 300. Check at 1024 and 1440.
- **Palette:** "Connected apps…" (`apps.open`) opens Settings at this section, section-focused.
- **Times:** `sheetClock`. Thousands take a thin space.

## 4. The screens

### A. Nothing connected

- Intro: "Let another app on this Mac see which sessions are running. It can’t read messages, send text or approve anything."
- Key, filled: **Connect an app**. Once an app is listed, the intro goes and the key reads **Connect another app**, unfilled, under the rows.

When Gnomon can't offer it, one sentence replaces the key. Apps already listed stay, with Disconnect.

| Cause | Sentence |
|---|---|
| `helper-too-old` | Update Gnomon to connect apps. Its helper is too old for this. |
| `no-root` | Finish setting up Gnomon’s approval key first, then connect apps here. |
| `no-certificate` | Gnomon can’t prove to other apps that it is Gnomon right now. Quit and reopen it, then try again. |
| `platform` | Connecting apps works on a Mac only, for now. |
| no `status.apps` | Update Gnomon to connect apps. |
| page not connected to the kernel | Not connected to Gnomon. Reconnect to see your apps. |
| not the Gnomon app's own window | Here you can turn things off and disconnect apps. To connect one or allow more, use the Gnomon app’s own window. |

Two causes keep a control:
- **Apps may connect is off:** "Connections are off, so no app can connect." The On/Off switch is the way back.
- **App limit reached:** "8 of 8 apps are connected. Disconnect one, or raise the limit under Limits and timing."

### B. Connect an app

Pressing the key sends `pair {op: 'open'}` with both choices on and swaps the key for the wait, in place.

| Part | Copy |
|---|---|
| Lead, 13.5/600 | In the other app, choose Connect to Gnomon. |
| Under the edge | 1:42 left · the code to compare shows here |
| Choice 1, On/Off | Include names |
| Its note | Project, session and branch names. They can reveal client work; you can turn them off now or later. |
| Choice 2, On/Off | Let it ask Gnomon to show a session |
| Key | Cancel |

- **Changing a choice** closes and reopens the wait with the new value, so the time starts again. Once a card exists the choices are gone.
- **Shared settings are a ceiling.** If names are off for every app, choice 1 is off and disabled: "Names are off for every app. Change that under Limits and timing."
- **The edge** loses ink from the right, one step a second. Its long ticks divide the window into twelve.
- **The wait comes from `status.apps.pairing`,** never from page memory: closing Settings doesn't cancel it, and a second window shows the same wait.

| Ending | Line under the returned key |
|---|---|
| Timed out | **No app connected** in 2 minutes. Nothing changed. |
| Timed out with a card open | **The code ran out.** Nothing changed. |
| Cancelled | **Cancelled.** Nothing changed. |
| Not now | **Not connected.** The app was told no. |
| The app stopped or failed, time left | The wait returns, with: **The other app stopped.** Still waiting; choose Connect to Gnomon there again. |
| Too many tries | ◆ Stopped after 5 tries. If that wasn’t you, another program may be trying to connect. Nothing was connected. |
| Connected | **Connected.** This is what com.example.tideboard sees now. You can hide any of it. |
| Connected again | **Connected again.** Its settings are as you left them. |

- The numbers are the settings' real values.
- The line stays until the next press in the section or until Settings closes.
- **After connecting, the app's row opens by itself**, so the first thing shown is what was given.
- **With Settings closed:** connected is a 6-second toast, "Connected com.example.tideboard", key "See what it sees". Too many tries is a warning toast that stays. Other endings say nothing.

### C. The card

Top to bottom:

1. Head: `⊙ gnomon · connect an app`, chip `hand only`.
2. Title: **Does the other app show this code?**
3. The code, three and three, between two 2px ink rules, the lower one graduated.
4. "If not, press Not now." (11.5/500)
5. Development build only: "◆ Development build: other programs on this Mac can control it."
6. Facts:

| Label | Value |
|---|---|
| app | The full identifier, last part bold; it wraps and is never cut |
| signed by | team EX4MPLE123, plus ", the same team as Gnomon" when true |
| can see | which sessions are running and their state, with project, session and branch names. Or: ", without names" |
| can ask | Gnomon to show a session (left out when not granted) |
| can’t | read messages, send text or approve anything |
| lasts | until you disconnect it. Or: until Jan 24 14:06 |

7. Keys: **Not now**, then **The codes match · password**.
8. "1:12 left · your Mac then asks for your password and names this app"
9. The contentHash line, then details as on other cards.

**Behaviour**
- **Nothing accepts this card but a press on its key.** No Enter default, letter, voice phrase, standing rule, today's grant or batch. The click-approvals unlock doesn't cover it: it always takes a fresh password.
- **Both keys ignore presses for the first 500 ms** after the card appears, so a press meant for something else can't land. They draw disabled for that time.
- **Focus:** if focus was in this section it moves to the card itself, never to a key. Otherwise it stays, and the sheet's head line reads "An app wants to connect", with the in-text key "Compare codes".
- **While the Mac asks:** the second key reads "Waiting for your password…", busy. If the password is cancelled the key comes back with "**Not connected yet.** The password wasn’t entered."
- **Not now** sends `pair {op: 'close'}`: no password.
- **In the stack** the card is always whole. While another card covers it, both keys are inert, as today.
- **Digits** come only from the card's hashed detail. If they are missing or not six digits, show no accept key and say: "This card has no code to compare, so it can’t be accepted. Press Not now and try again."
- **Stamp:** CONNECTED, then the usual fade.
- **The Mac's password dialog,** as the reason text: "connect com.example.tideboard (team EX4MPLE123): see sessions with names, ask to show one".
- **For the client package:** an app should show the code as `481 902`, grouped the same way.

### D. Connected apps

One ruled row per app: mark, identifier, then **What it sees ▸** and **Disconnect** (both quiet).

| State | Mark | Line under it |
|---|---|---|
| Connected | ● | connected now · team EX4MPLE123 |
| Not running | ○ | last seen Dec 24 18:20 · team EX4MPLE123 |
| Never seen since pairing | ○ | not seen yet · team EX4MPLE123 |
| Paused by you | ○ | paused · team EX4MPLE123 |
| Development build | as above | adds " · development build" |
| Expires | as above | adds " · until Jan 24" |
| Expired, if still listed | ○ | ended Jan 24, as you set. Key: Connect again · password |
| Disconnected, not saved | ○ | **Disconnected, not saved yet.** It can’t connect now. Gnomon keeps trying to save this; if Gnomon restarts first, check this list again. (No keys) |

**Refused programs** add an amber line:
- `wrong-program`, `program-changed`: "◆ Another program tried to use this app’s connection at 13:52. Gnomon refused it. If you didn’t expect that, disconnect this app and connect it again."
- `development`: "◆ A development build of this app tried to connect at 13:52. Those are off, so Gnomon refused it."

**Disconnect** acts on the first press. The row becomes "**Disconnected** com.example.tideboard. Connecting it again takes your password." until Settings closes.

Under the rows: **Connect another app**, then

| Setting | Control | Note |
|---|---|---|
| Apps may connect | On, Off | Off cuts every app at once and keeps them listed |
| New projects | Shown, Hidden | whether a new project appears by itself |

then **Limits and timing ▸**.

### E. What an app can see

Opens under its row. One row open at a time.

**The live list**
- Heading: "It sees 5 sessions now". Not connected: "It would see 5 sessions now".
- Line: "Ink is what the app gets. Grey is only for you." With two or more apps, add "Hiding a project hides it from every app."
- Project line: its name, then **Hide names** (or **Send names**) and **Hide**.
- Session line: mark, state, `title · agent · branch`, time since the change. Marks: ● working, ◆ waiting, ○ idle, – ended. An unknown state shows its word and no mark.
- Grey parts always carry words too: "· names not sent", "· no name of its own, so none is sent". The second matters: a session you never named shows its first message elsewhere in Gnomon, and that is never sent.
- Hidden projects come last: "Not sent: ledger-tools", key **Show**.
- After 12 sessions: "Show all 48". If cut by the limit: "Only 256 are sent. Change that under Limits for this app."
- Long titles wrap; nothing is cut.

| Empty | Copy |
|---|---|
| No sessions | **Nothing to show it now** · Sessions appear here as you start them. |
| All hidden | **Nothing to show it now** · Every project with sessions is hidden. |
| Paused, or connections off | **It sees nothing while it can’t connect** |
| List didn't load | **Couldn’t read what it sees.** Key: Try again |

**What you let it have**

| Setting | Control | Note |
|---|---|---|
| Names | Project, Session, Branch, each its own toggle | |
| May ask to show a session | On, Off | |
| May connect | On, Off | Off pauses it without disconnecting |

- **More than was granted:** the choice is disabled, with "You connected it without names. To send them, connect it again; its settings stay." Key: **Connect again · password**. For show: "You connected it without this. To allow it, connect it again; its settings stay."
- **A tighter shared setting:** "Off for every app, so it’s off here too."

Then **Limits for this app ▸**: the settings marked App in section 5.
- Not set here: the shared value, note "shared".
- Set here: note "only this app · use the shared one" (the last four words are an in-text key).

### F. The small session window

480 by 600. Only the session: head with title and Stop, transcript, its pending cards, one strip, the composer. No sidebar, stack or Settings. Closing it changes nothing.

| | Before the first press | After it |
|---|---|---|
| Strip | **Click to use this window** / com.example.tideboard opened it at 14:06 (fold fill, 2px ink top) | You can use this window now / the same second line (no fill, `--rule` top) |
| Stop, Deny, send, reply box | Disabled look, no action | Live |
| Open in Gnomon | Live | Live |
| Reading and scrolling | Works | Works |

- **The first press anywhere** is swallowed and only wakes the window. Keys turn live after the wait setting (500 ms) and get their edges at that moment. The second press of a double click does nothing.
- **Nothing moves** between the two states.
- **Every swap** to another session returns to "before", with that session's title and the new time.
- **Cards:** **Open in Gnomon** takes the place of Allow and Always, then **Deny**. Under them: "Approve it in Gnomon’s own window: another app opened this one."
- **Open in Gnomon** brings up the main window on that session with the card focused, never its Allow. The main window ignores presses for the same wait, its keys drawn disabled.
- **"Show" opens the main window** (warned): the same strip sits above the composer there until a press.
- **Approve in that window on** (warned): Allow comes back after Open in Gnomon, live only after the first press.
- **`in-use`:** the window stays as it is and says nothing. The app gets the answer.
- **Session ended:** the composer reads "This session has ended". **Gnomon stopped:** the strip reads "Not connected to Gnomon".

### G. In a project's settings

There is no separate page for a project today. The focused folder's own setting is Settings › Permissions › "Run mode · this folder", so the two switches go straight under it.

| Setting | Control | Note |
|---|---|---|
| Shown in connected apps | On, Off | |
| Include names | On, Off | Project, session and branch names, for every connected app |

- They change the same stored values as Hide and Hide names in E.
- If one or two of the three names are on, neither choice is pressed and the note says which: "Project names only".
- Hidden when Gnomon can't offer the feature or the session has no folder.
- Shown off: Include names is disabled, "Hidden projects send nothing."

## 5. Limits and timing

Line under the key: "For every app, unless you set one app or one project tighter." Four folds, one open at a time. A closed fold reads its main values. If any value is warned it adds "◆ 1 past the usual range".

Group and label are the exact copy. "App" means it also appears in Limits for this app.

| Group | Label | Key | Control | Note | App |
|---|---|---|---|---|---|
| **What is sent** | Names | `names` | Project, Session, Branch | | in E |
| | Loop sessions | `loopSessions` | Off, On | | |
| | Sessions you removed from the sidebar | `removedSessions` | Off, On | | yes |
| | Ended sessions stay for | `endedKeep` | number, min | 0 to 1 440 | yes |
| | Sessions sent at most | `sessionsMax` | number | 16 to 1 024 | yes |
| | Time between updates | `pace` | number, ms | 100 to 5 000 | yes |
| **Showing a session** | Apps may ask to show one | `appShow` | On, Off | | in E |
| | It opens in | `showWindow` | Small window, Main window | | yes |
| | It may take the keyboard | `showKeyboard` | Off, On | | yes |
| | Approve in that window | `appWindowApprove` | Off, On | | yes |
| | Presses count after | `showWait` | number, ms | 500 to 3 000 | |
| | Requests a minute, each app | `showRate` | number | 1 to 30 | yes |
| **Connecting** | New connections last | `pairLife` | Until you disconnect, or days | 1 to 365 | shorten only |
| | Time to connect | `pairWindow` | number, min | 1 to 10 | |
| | Tries each time | `pairTries` | number | 1 to 10 | |
| | Apps at most | `appsMax` | number | 1 to 32 | |
| | Connections for each app | `connsPerApp` | number | 1 to 8 | |
| | Time to sign in | `signinTime` | number, s | 2 to 30 | |
| | Development builds | `devBuilds` | Off, On | | |
| | Keep Gnomon running while an app is connected | `keepRunning` | Off, On | | |
| **What is recorded** | Each time an app shows a session | `recordShow` | On, Off | | |
| | The first connection each day | `recordConnections` | On, Off | | |

With `connect` and `repoShown` above, that is all 24.

**Changing one**
- A switch applies on the press. A number applies on Enter or on leaving the field; Esc puts the old value back.
- Outside what is allowed: "✕ 1 to 600", the field keeps the typing, nothing is saved.
- Not saved: "**Not saved.** Gnomon didn’t answer. Try again." If it changed elsewhere (`stale-base`): "**Not saved.** It changed in another window; this is the current value."
- **Wrong window:** wider choices are disabled, all described by the one line at the top of the section.

**Warned values** don't apply on the first press. The row opens a question under itself; the old value stays pressed until the answer.

| Setting | The question | Keys |
|---|---|---|
| Main window | Allow works in the main window. An app could bring it up just as you press something. | Use it anyway · Keep the small window |
| Take the keyboard | What you’re typing in another app could land in Gnomon when a session is shown. | Turn it on anyway · Keep it off |
| Approve in that window | An app could draw its own picture over Allow. This saves you no press: the first one there only wakes the window. | Turn it on anyway · Keep it off |
| Presses count after, under 500 | A press meant for something else could count here. | Use 200 ms · Keep 500 ms |
| Requests a minute, over 30 | An app could keep bringing windows up while you work. | Use 120 · Keep 6 |
| Ended sessions, over a day | An app keeps seeing sessions that ended days ago. | Use it · Keep 60 min |
| Time between updates, under 100 | Faster updates use more power. | Use it · Keep 250 ms |
| Sessions sent, over 1 024 | A very long list can slow Gnomon and the app. | Use it · Keep 256 |
| Time to connect, over 10 | For all that time any program on this Mac can ask to connect. You’d still compare a code. | Use it · Keep 2 min |
| Apps at most, over 32 | Each app is one more program that sees your sessions. | Use it · Keep 8 |
| Connections, over 8 | One faulty app could slow Gnomon down. | Use it · Keep 2 |
| Time to sign in, over 30 | A program that says nothing can hold a connection open that long. | Use it · Keep 5 s |
| Development builds | Other programs on this Mac can control a development build and see what it sees. | Turn it on anyway · Keep it off |
| Record shows, off | There will be no record of what an app opened. | Stop recording · Keep recording |
| Record connections, off | There will be no record of when apps connected. | Stop recording · Keep recording |

- "Use it" shows the number typed, as in "Use 120". "Keep" shows the value in force.
- A warned value in force keeps an amber note: "◆ past the usual 1 to 30 · back to 6". For a switch: "◆ on · turn it off". The last words are an in-text key that applies at once.

## 6. Keyboard and VoiceOver

**Tab order in the section:** heading, then each app row (What it sees, Disconnect, then the open part), Connect, the two shared settings, Limits and timing. During the wait: choice 1, choice 2, Cancel. On the card: the card, Not now, The codes match, details.

**Where focus goes**

| After | Focus |
|---|---|
| Connect an app | The lead line of the wait |
| The wait ends | Connect an app |
| Connected | The new app's name |
| Disconnect | The next app's What it sees, else Connect an app |
| Hide or Show | The same project's key where it now stands |
| Warned choice | The question's Keep key; after either answer, the setting |
| Esc | Closes an open question, then the open row or fold, then Settings. During the wait it closes Settings and does not cancel |

**What is spoken**
- Card name: "Connect an app. Compare the code." The code is one item, "Code: 4 8 1, 9 0 2", read first after the title. The drawn digits and both graduated edges are hidden from it.
- App keys carry the app: "Disconnect com.example.tideboard". Project keys carry the project: "Hide storefront from connected apps".
- The countdown is silent, except "30 seconds left" once.
- One polite live line per section speaks each ending, "An app wants to connect. Compare the code.", and saved changes. Too many tries is an alert.
- Grey parts begin with a hidden "not sent:".
- Project, Session and Branch are pressed or not pressed. On/Off pairs are radio groups with one Tab stop.
- Small window, on opening: "Checkout rounding, opened by com.example.tideboard. Not in use yet." Tab then Space on the strip wakes it. **Enter never does.**

**Not by colour alone:** every amber line has ◆ and words; ● and ○ have words; grey has words.

## 7. Motion

- The card uses the shipped arrival (160 ms fade), stamp and fade-out. Nothing else is animated: rows, folds and questions appear at once.
- The edge steps once a second with no easing. With reduced motion it steps once every ten seconds; the text still counts.
- The code never animates, blinks or counts up.

## 8. What the builder must not get wrong

1. The card shows in Settings, in place. Sending the person to the stack breaks the three presses.
2. Not now first; neither key filled; no key focused; 500 ms before either works.
3. The code comes from the hashed detail and is never logged, put in a title attribute or sent to a toast.
4. The app's own claimed name appears nowhere. Identifier and team wrap, never shorten.
5. The countdown changes one text node and one custom property. It must not repaint the sheet: that would drop focus and half-typed numbers. `repaint()` also needs to keep focus on `app:` keys and number fields.
6. The list in E comes from the kernel's view code. Don't rebuild it from the page's own sessions, and never show a derived title as if it were sent.
7. Hiding a project is per repo, for every app. The copy must not say "from this app".
8. In the small window nothing moves on the first press, and no key looks live before it is.
9. Identifiers, project names, titles and branches are text nodes, isolated for direction (`unicode-bidi: isolate`).
10. After the build run `atelier check --product gnomon`. It will report 34px as off the type scale: expected, once, for `--ca-fs-code`.
