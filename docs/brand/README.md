# The KiWi logo and mascot

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="kiwi-logo-dark.svg">
  <img alt="KiWi" src="kiwi-logo.svg" width="280">
</picture>

A kiwi whose beak is a fountain pen: the agent that writes the wiki on its own.

- **The kiwi** is the AI agent that does the work by itself.
- **The pen** is the writing and editing of what it knows.
- **The red line** is a source checked and cited.

## Files

| File | For |
|---|---|
| [`kiwi-logo.svg`](kiwi-logo.svg), [`kiwi-logo.png`](kiwi-logo.png) | the bird and the word, on a light background |
| [`kiwi-logo-dark.svg`](kiwi-logo-dark.svg), [`kiwi-logo-dark.png`](kiwi-logo-dark.png) | the same on a dark background |
| [`kiwi-symbol.svg`](kiwi-symbol.svg), [`kiwi-symbol.png`](kiwi-symbol.png) | the bird alone, in a square: an avatar, an icon |
| [`kiwi-symbol-dark.svg`](kiwi-symbol-dark.svg), [`kiwi-symbol-dark.png`](kiwi-symbol-dark.png) | the same on a dark background |
| [`studio.gif`](studio.gif) | the kiwis at work, as the Office page shows them |
| [`kiwis.png`](kiwis.png) | the six kinds of work, each in the twelve colours |

The web app draws the same shapes in code: the logo in `web/src/components/brand.tsx` (and, for the page the server
writes first, `server/src/api/app-markup.ts`), the favicon in `web/public/favicon.svg`.

## Colours

| | Light background | Dark background |
|---|---|---|
| The bird and the word | ink `#101011` | paper `#faf9f6` |
| The line | vermilion `#ff420f` | vermilion `#ff420f` |

In the interface the vermilion is the line under a citation's number and nothing else, the number itself in rust
(`#a13717`). What a reader acts on (links, the chosen tab or row, keyboard focus, a primary button) is pine
(`#175c4d`, `#93ddbe` in the dark), the green of the kiwi; a passage found or quoted lies on peach (`#ffede3`).
Everything else is ink with a little green in it (`#19231f`) and its greys, on paper (`#fbfbf8`).

## The kiwis of the Office page

Every agent is a kiwi with a desk of its own at the front of the room and a seat in the lounge behind it
(`web/src/office/kiwi.ts` draws them, `studio.ts` places them):

- its **hat and tool** show the kind of work it is doing: reading (`reader`), writing (`writer`), verifying
  (`verifier`), indexing (`indexer`), searching or planning (`search`), amending or publishing (`updater`);
- its **colour and the mark on its wing** (twelve colours, four marks) say which agent it is, kept by the agent's
  id so that it does not change with what the agent does;
- its **pose** says how the work goes: at the desk, thinking, waiting, stuck; on the sofa, with a coffee, a book,
  a stretch or a nap, when it has nothing to do.

Desks come in pairs in one continuous room. The room scales to the window and grows horizontally
with the team. Only the visible part is drawn. A person can pan with a mouse, scroll with a trackpad
or choose a name to bring the corresponding kiwi into view. Reduced motion puts each bird straight
at its destination.

## Motion

The matching light and dark SVGs live in `web/public/motion`. Each animation in `svg/` has a
still in `still/` with the same file name. `KiwiMotion` uses the still when motion is reduced or the
page is hidden. The home introduction plays once per tab. The search strip waits 180 ms so fast
queries don't flash, and reading, citation and save marks follow their respective events.
The surrounding control or status text carries the meaning without the drawing.

## Use

These files are part of the repository and under its licence, [Apache-2.0](../../LICENSE). Section 6 of the
licence does not grant the use of the KiWi name or logo as a trademark, beyond describing where a copy of the
software comes from.
