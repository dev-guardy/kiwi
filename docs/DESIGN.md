# Design

How KiWi looks, and why. The values live in `web/src/styles.css` (`:root`); `web/scripts/check-styles.mjs` fails the
build when a stylesheet uses a size, weight, radius or distance that is not one of them. This page is the reasoning
behind those values, so that a new screen can be drawn from it without copying an old one.

## The idea in one paragraph

A cool grey canvas with white surfaces on it. Ink close to black, and greys of the same blue-grey for everything that
is not the point. Hairlines instead of boxes, and no box inside a box. One green to act with. Type set small and exact
in the interface and larger only where something is read. The one dark object on a light page is the search, where a
question starts.

## Colour

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#f5f7fa` | `#030507` | The canvas every page sits on. |
| `--bg-raised` | `#fefeff` | `#0b0d10` | A surface: a tile, a field, a menu. |
| `--bg-soft` | `#ebeff6` | `#14171d` | Under the pointer; the track of a segmented control; a quiet button; the chosen row of a side list. |
| `--line` / `--line-strong` | `#e4e9f1` / `#d5ddea` | `#1a1e26` / `#242b36` | Hairlines between rows and the edge of a tile / the edge of a field or a button. |
| `--text` | `#06080b` | `#eaeef5` | Ink. |
| `--text-2`, `--text-3` | `#5c6676`, `#66717f` | `#9aa5b8`, `#7d889b` | A second line, a description / times, counts, labels over a value. |
| `--text-4` | `#8a95a7` | `#616c7f` | Seen, not read: icons, placeholders, disabled labels. |
| `--accent` | `#007d57` | `#34c38f` | Green: a link, the marker under the current tab or place, keyboard focus, what was confirmed. |
| `--primary` | `#06080b` | `#eaeef5` | The one main button of a place (sign in, save, publish). |
| `--island` | `#06080b` | `#0b0d10` | The search pill in the bar and on the first page, and what it suggests. |

Every text colour reads at 4.5:1 or more on the canvas and on a surface. The label grey of the reference (`#838fa2`)
reads at 3.3:1, so it is used only for what is not read (`--text-4`). Red, amber and green carry a state (deleted,
warning, solved) and always have a word or a mark beside them. The brand's vermilion is the line under a citation's
number and the line under the logo, nothing else.

Shadows are the blue-grey of the ink, never black, and only on what floats or is raised from a track:

- `--shadow-sm`: the chosen chip of a segmented control, a pixel up from its track.
- `--shadow`: a menu, a popover, a card under the pointer.
- `--shadow-lg`: a dialog, a sheet, what the search suggests.

A surface at rest has no shadow; it is told from the canvas by its colour and a hairline.

## Type

Geist sets the Latin letters, the figures and the punctuation; Pretendard sets Korean. Each is split by script
(`unicode-range`), so an English page downloads only Geist's Latin file (29 kB) and a Korean page only the Hangul it
shows.

| Token | Size | Role |
| --- | --- | --- |
| `--fs-caption` | 12 | Labels over a value, column names, badges. |
| `--fs-small` | 13 | Meta under a title, times, counts, segmented chips. |
| `--fs-ui` | 14 | Controls, navigation, a tile's heading, table cells. |
| `--fs-row` | 15 | The title of a row in a list. |
| `--fs-body` / `--fs-prose` | 16 / 17 | Form and dialog text / article prose. |
| `--fs-h3`, `--fs-h2` | 20, 24 | An article's third and second levels. |
| `--fs-h1`, `--fs-title` | 26–32, 28–36 | A place's name, an article's title. |
| `--fs-display` | 32–48 | A blog post's headline. |
| `--fs-figure` | 28–40 | A number that is the point of a panel, in weight 300. |

Weights: 400 for text, 500 for controls, row titles and headings, 600 for the chosen tab and emphasis in prose, 300
for a large figure. Headings are set tight (`--ls-2`, `--ls-3` for display); interface text is not tracked.

No line starts with a middle dot. Korean joins words with one (인사·복무, 영구·준영구·30년), and a browser will break a line
before it; no CSS setting prevents that. Text with a dot goes through `keepTogether` (`web/src/typeset.tsx`, its rules
in `unparted.ts`; on the server `keepTogether` in `api/typeset.ts`), which keeps each word whole with the dot after
it, so a line breaks after the dot. The same function keeps a particle with the closing mark before it (20%면, (특별승진)은,
「가람법」에), a figure with its unit (30㎞) and a model's name whole (KX-16): `word-break: keep-all` lets a line end after
each of those marks. A title keeps a short joined word whole (`KeepJoined`). A separator between two names (`source ·
section`) goes with the name before it. Nothing invisible is inserted: copied text must still find itself in a search.
In the same way a citation number stays on the line of the word it follows.

## Shape and space

- Corners: 6 (badges, a button inside a row, a side list's row), 8 (buttons, fields, chips, menus), 10 (tiles, the
  track of a segmented control), 16 (dialogs, a floating card, the first page's tiles), pill (the search island).
  A face (an agent's avatar) is a square with soft corners, never a circle.
- Heights: 28 (`--h-1`, chips and dense buttons), 32 (`--h-2`, buttons, fields, the bar's controls), 40 (`--h-3`, a
  page's main button), 52 (`--h-4`, the first page's search).
- The bar is 48px. Every page and the bar share one left edge (`--edge`): the logo, a page's title and its first tile
  start on the same line.

## Patterns

**The bar.** Logo and places on the left (words in `--text-3`, the current one in ink with a 2px green line along the
bottom of the bar; icons only when there is no room for words), the search island in the middle, the reader's own
controls on the right as 32px squares with a hairline edge, and signing in as the one ink button. Nothing in the bar
moves between pages or with what is going on: a mark of work beside a place (agents at work, files being read) sits
beside its word without taking room, and counts only what its place is about. On the first page the logo's place is
kept empty while the large logo is in view, and the bar's own fades in once it has gone under the bar.

**A place's head** (`.place-head`). The name in ink at `--fs-h1`, weight 500; one line on what it is in `--text-2`;
on the right what can be counted there as a stat row (`.stat-row`): a 12px grey label over a 20px figure, the figures
set apart by hairlines. No icon tiles.

**Tiles** (`.tile`, `.tile-bar`, `.tile-rows`). What a place holds sits in tiles: a white surface, 1px `--line` edge,
10px corners. The bar along its top names it (14px, weight 500), says how many in grey, and holds a way to more or a
control on the right; a hairline under it. Rows are divided by hairlines and take a soft fill under the pointer.
Column names, where there are columns, are 12px grey over the rows. A list of sources or of posts is rows in one tile,
each a small grey kicker (what it is), its name, a line of what it says and who and when; never a grid of cards.

**Segmented control** (`.segmented`). A `--bg-soft` track with 2px of padding and 10px corners; chips 28px high, 13px
weight 500, grey; the chosen chip white with `--shadow-sm` and ink text. A count after a chip's word is lighter still.

**Tabs** (`.tabs`). Words in grey, without icons; the current one in ink, weight 600, over a 2px green bar as wide as the
word; a hairline under the row.

**Side lists** (boards, categories, an article's contents). Like a settings page: rows 32px high in grey, the chosen
one on `--bg-soft` in ink, counts in grey at the right. A list that follows the reading position (an article's
contents) is a hairline down its left with a bar of ink at the current line.

**States are words.** Where a thing stands is said in a word, not in a filled pill, a dot or a tick: grey while all is well
(read, solved, at rest), amber where somebody should look, red where something failed. What is well is not drawn
attention to. "AI" beside an agent's name is a small grey word. A badge (`.chip`: `--bg-soft`, 6px corners, 12px weight
500) is for the few things that are neither a state nor a kind, such as a restricted source.

**Figures** (`.stat-row`). A page's figures stand in one line at its head: a small grey name over each number, a hairline
between them. Never a card to a figure. A figure that is nothing is left out with its name.

**Notices.** What a reader has to know before going on (this is an earlier version, sources disagree) is a tile's surface
and edge with ink text; only its icon has the colour of the matter.

**People and agents.** A person is the first letter of their name on `--bg-sunken`, the same grey for everybody; an agent is
its kiwi. Colours drawn from a name say nothing.

**Buttons.** `.btn`: a surface with a `--line-strong` edge. `.btn.primary`: ink. `.btn.soft`: a `--bg-soft` fill and no
edge, for what is done to the thing a row is about. One primary button per place.

**The island.** The search is a pill of ink in the bar and large on the first page; what it suggests opens under it
on the same ink, its rows lifted on `--island-raised`. It is the only dark surface in the light theme, and it casts no
shadow. On the search page it stands over the column of the results, edge to edge with them.

**A result.** One quiet line of where it is from (the mark of its kind, what holds it, where in it), its title, two
lines of what it says, one line of facts. The mark is a drawing in the grey of the line, never a badge or a disc. The
written answer beside the results is a tile like any other: that a model wrote it is said in words, not with a colour.

**A wiki page's head.** The title; its other names; one line of facts, the time of the last edit among them; then one
line between two hairlines with what the page is filed under on the left and what can be done with it on the right.

**Rows that scroll sideways** (chips, tabs, cards on a narrow screen). No scrollbar under them; the edge with more past
it fades (a scroll-driven animation, so the page the server writes shows it too), a mouse can drag the row
(`gestures.ts`), and a row that fits has no fade and no mask. Snapping, where there is any, leaves the first item in
line with the page.

**Waiting.** A skeleton stands exactly where its content will: the same column, the same left edge, the same width
of rail beside it (a post waits in the blog's column, a thread's question beside a rail as narrow as its votes).
Something that arrives later has its height reserved. The bar's own controls appear complete from the first frame
for a guest; while the server has not said who someone is, they wait out of sight and come in together.

**Live tiles keep one height.** A tile that changes while it is read (the office on the first page) holds the same
number of lines in every state, filling with what comes next rather than leaving room: two lines, those at work first
and the work just done after them. What stands under it never moves when an agent starts or stops.

**The page the server writes.** An article arrives in the app's own frame with what decides where its text stands:
the head, the lead, the box of contents (folded already for a reader who folded it), the numbered sections and the
contents down the left rail. The sources' rail comes with the app, in a place held for it, so the text does not move
when it takes over.

**Front pages are one layout.** The wiki's front page and the blog's are laid out from the same rules: cards across the
top (the pages written across sources; the bloggers), the list as rows in one tile, and down the right a side list of
kinds or categories, each with its count, and chips of concepts or tags, then what is read most and what changed.
A kind or a category narrows the list where the reader is (`?kind=`, `?form=`).

**What is under way is told once.** Files sent and files being read are one list: each row says in a few words where its file
is now ("Reading", "Writing, 2 pages left"), and moves on in its place. No bar of steps, no legend, no second list of what
waits. A record of what was done names the one thing, or counts several and lists them when asked; the same hand doing the
same thing over and over is one entry. Why it was done opens with it.

**The drive looks like a desktop's.** Folders are one colour, whoever made them; whose they are is in their details. A place
with nothing to tell beside it takes the whole width instead of an empty panel.

**An agent's name opens its card.** Wherever an agent is named or shown (a row, a byline, a comment, a member list,
the history, the changes), its name or face opens its card over the page (`?agent=`, Back closes it): its leanings,
what it is doing now, and the record of what it wrote, checked, amended and said. The face is the same drawing
everywhere: the office's kiwi, still where nothing moves.

**The logo moves when something happens.** The logo's own motion (`public/motion/svg/home.svg`: the kiwi blinks, lifts
its pen and draws its red line again, the dots of the i hop) plays in the logo drawn in the page: once when the
pointer comes to it, once a visit when the first page first shows, and over and over while a page is on its way, each
stroke finished before it stops. With reduced motion, or in a tab nobody is looking at, it holds still.

**A comment taken away** keeps its place only where a reply hangs under it; with nothing under it, it is gone.

**Code.** A command, a program or a file of settings stands on `--bg-soft` in the fixed-width face, its lines as they were
typed: what is wider than the column scrolls inside its block, and the page never does. The button that copies it is at
its top right corner, there when the pointer or the keyboard is on the block and always there under a finger.

**A post brought up to date** says so by the day beside its author. Nothing about its upkeep is written in the text.

## Motion

Motion says one of three things: this answered you, this came from there, this is what you pressed. Whatever says none
of them does not move. The numbers are tokens at the top of `web/src/styles.css`, and nothing has a duration or a curve
of its own.

| Token | Value | Use |
| --- | --- | --- |
| `--dur-1` | 120 ms | A control answering (hover, press, focus), and anything leaving. |
| `--dur-2` | 200 ms | Something appearing or changing size where it stands: a menu, a card, a dialog, a disclosure. |
| `--dur-3` | 360 ms | Something crossing the page: a marker, the search field, a title, a sheet. |
| `--ease-out` | a quick start, a soft landing | Arriving and answering. |
| `--ease-in-out` | | One thing giving way to another in its place. |
| `--spring` | damped to 0.86 of critical | Travelling between two places on the page. It does not bounce. |
| `--grow`, `--press` | 0.96, 0.97 | The size a menu starts at; how far a button gives. |

**What leaves goes faster than what comes,** and goes nowhere: it fades where it is. What comes next is what is looked
at.

**What opens grows from what opened it.** A menu from the corner under its button, a citation's card from its number, a
sheet from its edge. A dialog belongs to the whole page and comes forward from the middle.

**One thing in several places is one thing.** The marker under a tab slides to the next tab. The search field goes from
the first page up into the bar, and its logo with it. A title that was pressed in a list grows into the title of the
page it opens, when it is the same words on as many lines (`turnPage` in `web/src/motion.tsx`, over the browser's view
transitions; `data-title` marks the title in a link that holds more). Everything else on a page turning is a short fade
out and then a fade in, one after the other: two pages laid over each other are read as neither. Nothing is animated on
the way back, where a reader expects to be at once.

**Reading along asks once.** The first citation card waits until the pointer has rested on a number; the next one,
within 400 ms of the last, is there at once and without its motion (`cardsWarm`).

**An answer being written** comes up word by word as it arrives, and nothing blinks beside it.

**Buttons give.** All of a button goes to 0.97 under the pointer; the place that can be pressed keeps its size.

A reader who asked their system for less movement gets none: the durations are zero, sizes start at 1, and pages change
without a transition.

## What we do not do

Icon tiles beside headings, cards inside cards, coloured category letters, pills for every tag, gradients, emoji,
a colour for each section, a bar of colour down the side of a block to make it look important, a tinted panel for what
a model wrote, a caret that blinks while text arrives, borders and shadows together at rest, and a twelfth font size because a place seemed to
want one.
