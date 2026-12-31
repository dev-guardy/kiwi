# File formats

What this server reads, how it reads each format, what it records when the reading is incomplete, and the limits that keep a hostile file from holding the worker. The list of accepted formats comes from one registry (`server/src/parse/registry.ts`). The upload form (`GET /api/formats`), the watched folder and this table are all built from it, so no format can be accepted unless a parser reads it.

Words follow [GLOSSARY.md](GLOSSARY.md): a **source** (자료) has **versions** (자료 버전), which are cut into **passages** (근거 구간), and sources sit in a **collection** (자료 묶음).

## Support

Each format has one of four statuses:

- **full**: read natively and checked on real files.
- **partial**: read natively, with the known gaps listed in the table.
- **via converter**: another program (LibreOffice; `heif-convert` for the photographs of phones) converts the file to one the native parser then reads. Without the program the file is accepted and its version is recorded as `unsupported` / `converter_missing`.
- **not supported**: refused at upload with a reason.

"Checked on" means the files the parser was run on and its results inspected; "synthetic" means small files made for the tests (`server/test/fixtures/formats/`).

| Format | Extensions | Status | How | Checked on | Known limits |
|---|---|---|---|---|---|
| PDF | pdf | full | pdf.js: text by columns, tables found from ruling lines; tables of figures printed without them, read from where the figures stand, those led to their labels by rows of dots too; with the layout service (`LAYOUT_BASE_URL`), any table printed without them, found by a layout model and filled with the page's own text; pictures, outline | 45 real PDFs, 1,164 pages (regulations, analyst reports) | A page without a text layer, or with garbled text (fonts without a usable character map, text drawn as outlines), is sent to the vision model page by page. Text is garbled when a third of its characters are ones no document writes: private-use code points, Latin-1 letters standing for the bytes of CP949, letters that all stand the same distance from the ones printed ("5IF" for "The"), or, when a map sends glyph numbers to arbitrary code points, letters of a dozen unused scripts and symbols in one word. It is judged font by font: a garbled font's text is dropped, and a page that loses a tenth of its text that way is read from its picture. Two pages printed on one sheet are read one after the other where most sheets of the file are set so, and a table that crosses a sheet's middle is kept whole. A chart whose axis and labels are text is given with them (its legend, its figures) in its caption, and one that prints its values with a table of them, each beside its year. A page turned on its side (`/Rotate` 90 or 270, as some book printers set every page) is read as it is shown: its text, rulings and pictures are taken into the space of the page set upright. Text set in two columns is read down each column, and in three or more (`parse/pdf-columns.ts`), which are told by where lines start, evenly apart, and fill the width between. Running headers above them, full-width parts such as a title, abstract or footer, and tables and pictures that cross the gutter are read across. Two tables side by side are read one after the other. A narrow sidebar beside the text (an analyst's name, a rating, the price, as reports set their first page) is read on its own, before the text; it is told from labels beside values, as on a form, because its lines keep a spacing of their own and the text beside it is wide and starts at one edge. Lines of figures that stand under one another, with labels before them and a head over them, are a table printed without rules, its names over several columns said of each (`parse/pdf-aligned.ts`). A line that ends in three figures or more and is in no such table is still a row, and the line under it is never run into it. Nor is a line set with wide gaps inside it (a heading beside the company's name, two titles side by side) run into the line before or after it. Under a head of three periods or more (2024, 2026F, 1Q26), two rows or more, each a label and exactly as many figures, are kept as that table's rows; two statements printed side by side under one line of two heads stay side by side. When one side is numbers without labels (one table, or a column beside a table) the page is read across and flagged `order_uncertain`. A text run printed across a ruling between table cells is cut at the space where the ruling falls. The lines of a cell that wrapped are joined by how the table broke its lines: the room a line had is its column's width less the margin its lines keep from the rulings (for a centred column, the widest line's), and a table most of whose wrapped lines (between two Hangul or Chinese letters) stop short of their room by a space and a letter breaks by words, so a line there ended a word unless the word was too long for a line of its own; one whose wrapped lines are mostly filled to the last letter breaks anywhere, and the body text's inference decides, except that two words of two letters or more the document writes on their own elsewhere stay two words. A column too narrow for three letters holds no word whole (a label set a letter to a line), so its breaks join. A line printed at another size than the one above it (a small number over a name) is another unit, a line that opens an item stands apart, and a Latin word goes by the hyphen rule. A name broken over two lines of a narrow cell is one name again, and a title that wrapped where its words end keeps its spaces. A chart or diagram drawn with lines is not taken for a table: a grid whose numbers sit on its lines (axis ticks), lines that run off the page, far more strokes than a grid of its size needs, or a cluster of four or more small boxes with a word or two each, becomes a picture whose words (title, axis and legend labels) are its caption, flagged `figure_unread` unless the vision model reads it. Number rows whose table was lost are flagged `table_flattened`. Running headers and footers are lines repeated at the top or bottom of at least 40% of the pages. Headers that alternate between facing pages (the company on one side, the analyst on the other) are counted on each side; a header of two lines is taken whole when its second line keeps its place on every page; a line that only ends its column, such as “자료: …” under the last chart, is kept unless it too keeps its place. A header's words set again as a title (the company over its financial statements) stay in the text but do not name the passage. Words drawn twice in the same place (a heading printed again over itself, a page drawn over its template) are read once, also where the two printings stand a hair apart or a line is drawn in overlapping pieces (`parse/pdf-doubled.ts`). Figures set small and high are read as such ("10⁴", "35.2¹⁾"), and not as one more figure. The numbers a bill or a transcript prints beside its lines are left out (`parse/pdf-numbered.ts`). A Latin word cut at a line's end is one word again where the document writes it so. Lines of text broken where the page ends them are joined by what the document writes where no line breaks it: two halves the document writes as one word elsewhere are one word, two words it writes one after the other are two, and two words each written on its own are two when words open with the second's first letter more often than they hold it. A heading printed larger than the text that wrapped is one heading again where its next line opens with a word that would not have fitted in the room its line left, and is spaced there when that room held a letter or more. A table of contents is taken out wherever it stands: three entries or more one after another, each a name, leader dots (an ellipsis counted as three) and a page, with the first lines of entries that wrapped, and under a contents marker the run of chapter and article names it lists without a page, as far as the last one printed again in the body. A document is cut as a regulation only from articles that run in order (제1조, 제2조, …); one that quotes articles as it reasons (a book of rulings) is cut by its numbered headings, a number set straight against the word after it ("3.단시간근무자") included. Numbered headings are set at the depth their numbers say: a run starting again at 1 under an item that has text lies within it, the next number goes back beside the item it follows, a chapter holds the items numbered in it, and a heading printed larger may be long. Notes printed at the foot of a page (small print opening with a note's mark) are moved to where the paragraph above them ends, when that paragraph runs on to the next page; a picture set inside a sentence (the line after it opening with a particle, or the two halves a word the document writes whole) is moved the same way, and a table's head printed again over its rest on a new page is taken out. A date broken after its month ("(대법원 1992. 7." / "28. 선고") goes on with its day. A heading printed three times or more in one file is a banner over each part ("COMPANY UPDATE" over every company's note): a passage it would name is named by the title printed on its page. Encrypted → `encrypted`. At most `PDF_MAX_PAGES` pages. |
| HWP 5 | hwp | full | the HWP engine (rhwp): paragraphs, tables, pictures, text boxes and groups of them (as deep as boxes go in boxes, a table in a box kept a table), footnotes after the paragraph that calls them, endnotes at the end where they are printed; the numbers set by a paragraph's style and those in a caption ("표 1"), which the engine leaves blank, taken from the page as printed; headings by how they are printed, their titles in a table of one row among them (`parse/print.ts`); the signs only this word processor has ("󰡔", "󰊱") as the ones they are drawn as (`parse/private-use.ts`) | 10 real files, 435 pages; 316 files of rhwp's samples, 97.9% of their printed lines (`server/bench/formats.ts`) | A line the engine's own text export has that the structured reading did not reach (a box set in a table's cell) is put back after the last line of the export the reading has. An equation in a paragraph of the text is read where it stands, written as a formula is typed in running text ("(a+b)/c", "x^2", "√5", `parse/equation.ts`); one in a note or a text box is not. A password-protected file → `encrypted`. A `.hwp` that is HWPML inside (XML, as the national law database exports acts) is read the same, with the tables it holds as pictures. "Distribution" HWP (배포용 문서) has not been checked on a real file. |
| HWPX | hwpx | full | the HWP engine, as HWP 5 | 3 real files, 173 pages; 227 files of rhwp's samples, 97.4% of their printed lines | As HWP 5. |
| HWP 3.0 | hwp (old signature) | full | the HWP engine, as HWP 5; LibreOffice → DOCX, where there is one, for a file the engine reads nothing of | 22 files of rhwp's samples, every printed line | |
| Word | docx, docm, dotx, dotm | full | own parser (`parse/docx.ts`): headings, by how they are printed where the file marks none (`parse/print.ts`), lists, tables with their merged cells and pictures; the numbers Word sets by itself ("제3조", "가.", "2.1") counted as Word counts them; equations as a line of text where they stand (`parse/omml.ts`); charts as the tables of their numbers (`parse/chart.ts`); footnotes after the paragraph that calls them, endnotes at the end, comments after their paragraph; each distinct paragraph of the headers and footers once, ahead of the text, page-number fields left out | 130 files of Apache POI's test data: body 100%, headers and footers 94%, text boxes 100% of their text | Text taken out by a tracked change and hidden text are left out. Marks typed in a symbol font (Wingdings, Symbol) are read as the characters they are drawn as; one of a font nobody has a table for is dropped. A document nested too deep for a tree (a table in a cell hundreds of times over) is read paragraph by paragraph, without its structure. Password-protected Office files are refused at upload (`encrypted`). |
| Word 97–2003 | doc, dot, wps | via converter | LibreOffice → DOCX. A .wps of WPS Writer or Microsoft Works, and a document Word 2003 kept as XML, are read the same | synthetic (1.3 s with the Docker wrapper); 4 files of Microsoft Works | |
| OpenDocument text | odt, ott | via converter | LibreOffice → DOCX | synthetic (1.3 s) | |
| RTF | rtf | via converter | LibreOffice → DOCX | synthetic (1.1 s) | |
| PowerPoint | pptx, pptm, ppsx, potx | full | own parser; slides drawn by LibreOffice when it is present, for the vision model | 6 real decks, 199 slides; 89 decks of Apache POI's test data, 99.9% of their slides' text | A slide without a title is named by its most prominent text: the largest print towards the top, a title set over two lines or two boxes joined, a section name every other slide repeats passed over, a row of three items or more taken for a list. What most slides repeat in the same place (the deck's name, a page number) is taken out of the text and kept in `removed.furniture`; the deck's name stays once, on the first slide, and is taken for the title when there is no title slide. A chart is named by its title, or by the caption centred under or over it; figures typed over it (the totals over stacked bars) and its short labels are kept as lines of their own, and a chart that draws a table on the same slide is named, not read twice. List levels are marked “-”, “◦”, “▪”, “·”. Speaker notes come last, then the comments left on the slide, each with its answers. Without LibreOffice, slides that are only pictures stay unread → `needs_ocr` / `slides_image_only`. |
| PowerPoint 97–2003 | ppt, pps, pot | full | own parser (OLE) | 3 real decks, 71 slides | |
| OpenDocument slides | odp, otp | via converter | LibreOffice → PPTX | synthetic (1.3 s) | |
| Keynote | key | via converter | LibreOffice → PPTX, then as a deck | 6 files of Apache Tika's test data, 1.9 s each | A presentation of a version LibreOffice does not know is read from the preview Keynote keeps in it (`QuickLook/Preview.pdf`), where there is one. What stands on a master slide only is left out. |
| Pages | pages | via converter | LibreOffice → DOCX, then as a document; the preview as for Keynote | 9 files of Apache Tika's test data: text, tables, headers, footnotes, comments | A password-protected one is refused. |
| Numbers | numbers | not supported | refused with what to do: save it as .xlsx | | LibreOffice puts figures of its tables in the wrong place, which is worse than not reading them. |
| Excel | xlsx, xlsm, xltx, xltm | full | own parser: sheets become headings, cells become table rows as displayed (number formats, merged cells); a sheet's name is never taken for the file's title, the title in its properties is. After a sheet's rows, in their order on the sheet: its charts as the tables of their numbers, its text boxes, the notes on its cells (a threaded comment's thread in place of the note Excel writes for it, the author's name taken off), and its pictures, read as a document's are (`parse/sheet-extras.ts`) | synthetic; 50,000 rows in 33 ms; 350 workbooks of Apache POI's test data: text boxes 99.6%, notes 94% | Hidden sheets are skipped and counted. A workbook whose formulas have no stored results (one written by a program and never opened since) is calculated by LibreOffice when it is configured; without it, and for a function it does not know, the cell reads as empty (`value_missing`). Pages are written from the first `SHEET_MAX_ROWS` rows of a sheet and its last `SHEET_TAIL_ROWS`; the rows between, the columns of a sheet wider than a table is written, and the sheets after a workbook's cells are used up are kept to be searched and opened, up to `SHEET_FOUND_ROWS` rows in a workbook. XLSB is not supported. |
| Excel 97–2003 | xls, xlt | via converter | LibreOffice → XLSX; a workbook Excel 2003 kept as XML is read the same | synthetic (1.2 s); 2 real XML workbooks | As for XLSX. |
| Excel, binary | xlsb | via converter | LibreOffice → XLSX | 9 files of Apache POI's and Tika's test data: cells, charts, text boxes, notes | As for XLSX. |
| A report "saved as Excel" (or Word) by a web system | xls, xlsx, doc … | full | what the file is, not what it is called: a web page with its tables, lines with tabs or commas, or a saved web page (MHTML) | synthetic, in UTF-8, EUC-KR and UTF-16 | |
| OpenDocument sheet | ods, ots | via converter | LibreOffice → XLSX | synthetic (1.4 s) | As for XLSX. |
| CSV / TSV | csv, tsv, tab | full | own parser: encoding sniffed (BOM, UTF-8, CP949/EUC-KR), delimiter sniffed | synthetic; 200,000 rows (9 MB) in 152 ms | As for a sheet of a workbook. |
| Web page | html, htm, xhtml, shtml | full | main text, headings, tables; scripts, styles, navigation, lists of the page in other languages, what is marked as not for print and form controls dropped | synthetic | Remote pictures and links are **never fetched**; they are counted (`remote_skipped`). The charset is read from the bytes where the declaration cannot be true (a page saved again from Word that still says UTF-16). Pictures embedded as data: URIs are read. Only web intake follows links, under a web source's rules ([WEB-INTAKE.md](WEB-INTAKE.md)). |
| Saved web page | mht, mhtml | full | MIME parts → HTML; embedded pictures | synthetic | |
| Mail | eml | full | From/To/Cc/Date/Subject as a header block; body (HTML or text, a plain one with its broken lines joined, `format=flowed` as it says, and what it quotes marked once for each paragraph); each attachment becomes an upload of its own | synthetic | Remote content is not fetched. Pictures under 20 KB (logos, icons) are skipped. At most `MAIL_MAX_ATTACHMENTS` attachments and `MAIL_MAX_PARTS` parts. |
| Mail saved from Outlook | msg | full | own parser (OLE): the message is put back into the mail it was and read as one; its HTML is taken out of the RTF Outlook wraps it in, so tables stay tables; attachments and mails inside it as for mail | 18 files of Apache POI's and Tika's test data | Appointments, contacts and tasks give their text and no more. |
| Captions of a recording | vtt, srt | full | what one voice says without a break is a paragraph, with the time it begins at and the name of who speaks where the file gives one; a long speech is cut at the end of a sentence every 400 letters or so, so that what is said late in it has its own time | synthetic | The recording itself is a source of its own (below). |
| Recording | mp3, m4a, m4b, wav, aac, ogg, oga, opus, flac, amr | with a transcription service | what is said in it, written down by the service (`TRANSCRIBE_BASE_URL`, any `POST /audio/transcriptions`), then read as captions are; every paragraph opens with its time, and the source's page plays the recording from there | 18 files of one speech as macOS and ffmpeg write them, cut and compared with the original sound; a 21-minute agenda of 130 items | MP3, M4A, WAV and AAC are cut into stretches the service takes, which overlap by 20 seconds and are joined by the words both have; another kind is sent whole, and refused with a reason when it is larger than the service takes (`recording_too_large`). A stretch the service failed on is counted (`seconds_unheard`) and is the only one asked for when the file is read again. Passages carry `from_recording`: names and numbers may be misheard. Without the service it is accepted and recorded as `unsupported`. |
| Video | mp4, m4v, mov, webm, mkv, avi, 3gp | with a transcription service | as a recording; of MP4 and MOV only the sound is sent | as above | What the picture shows is not read. MP4 made of fragments, WebM, MKV and AVI are sent whole. A video over `PARSE_MAX_FILE_MB` can be saved as sound only and uploaded so. |
| EPUB | epub | full | chapters in spine order, as HTML | synthetic | DRM-protected books → `encrypted`. |
| Markdown | md, markdown | full | [micromark](https://github.com/micromark/micromark) with tables and footnotes, then as a web page | 32 acts and decrees (385,000 words, no mark left in the text), 1,009 README files of packages | Read without its marks (bold, escapes, code ticks), so that what is searched for and what is read are the same words. A block of code keeps its lines and how far each is set in, here and in every format read as a web page. Tables are tables, typed or in HTML. A line ends where its writer ended it; one broken by an editor's margin is joined. An item keeps its number and the kind of its number (“1.”, “1)”). The anchor after a heading (“{#lighting}”) is no part of it. The fields above the text (front matter) are read as lines and give the title. A link to a web address says the address after its words. A picture kept elsewhere is not fetched; its alternative text is read. A formula between dollar signs is said as a person types it in running text (“(a+b)/c”, “√(d_k)”). Links between notes (“[[…]]”) read as their words; what an editor of notes keeps for itself (remarks between “%%”, names of blocks, the look of a page) is left out. Notes that come with their pictures: [Files that belong together](#files-that-belong-together). |
| LaTeX | tex, ltx | full | own reader (`parse/latex.ts`), then as Markdown: sections, figures, tables, equations and statements with the numbers they are printed with, references by those numbers, citations by the numbers of the list, the author's own commands put in where they are used | the sources of 10 papers of arXiv, in one file and in dozens; synthetic | A figure drawn in LaTeX itself (TikZ) is not drawn; its caption is read. A paper in several files is one source ([Files that belong together](#files-that-belong-together)). |
| reStructuredText | rst, rest | full | own reader (`parse/markup.ts`), then as Markdown: headings by the order their lines are drawn in, grid and simple tables, list tables, notes and versions as they are printed, references by the title they lead to | manuals of Python, Ansible and the Linux kernel; synthetic | A file another includes is not read with it. Remarks to the writer are left out. |
| AsciiDoc | adoc, asciidoc | full | own reader, then as Markdown: tables however their cells are broken over lines, lists of terms, notes, attributes put in where they are used | the manuals of Git and Asciidoctor, a Korean book; synthetic | As above. Both sides of a condition (`ifdef`) are read. |
| Org | org | full | own reader, then as Markdown | the manual of Doom Emacs; synthetic | |
| Notebook | ipynb | full | its text as Markdown, its programs as they are, and what they printed: tables as tables, pictures as pictures | 5 notebooks of public courses; synthetic | An output longer than a screen is cut, and says so. |
| Data | json, jsonl, ndjson, geojson | full | own reader (`parse/data.ts`): a list of records is a table with a column for each field most of them have, read and found as a sheet is; records of long texts are parts under their names; what stands alone is a line, "name: value" | public data (countries, earthquakes, questions and answers); synthetic | A long list of numbers (a measurement, a vector) is said by how many there are. A file with comments, or broken, is read as text. |
| Calendar | ics, ical | full | own reader (`parse/cards.ts`): a table with a row for each event: day, time, how often, place, who asks and who comes; read and found as a sheet is | synthetic | A time is told on the calendar's own clock, which is named when it is not the installation's. An invitation in a mail is part of the mail. |
| Contacts | vcf, vcard | full | own reader: a table with a row for each person (versions 2.1 to 4.0) | synthetic | Photographs in it are not read. |
| XML | xml, rss, atom | full | data as for JSON; writing (words with elements among them) as its text | open-data responses, news feeds, an article in JATS; synthetic | One that is a web page, an Office 2003 document or a drawing is read as that. |
| Text | txt, text | full | own reader (`parse/text.ts`): lines broken at a margin joined to paragraphs, headings by how they stand apart or are underlined, tables set with spaces, boxes drawn with signs; encoding sniffed as for CSV | books, standards, licences and terms; synthetic | A text whose lines are its paragraphs, its items or its verses is left line by line. |
| Settings | yaml, yml, toml, ini, cfg, conf | full | own reader (`parse/settings.ts`): shown and read as they were written, with how far each line is set in; cut where a part begins, with the remarks above it, and headed by its name | synthetic | |
| Conversation | txt, json | full | own reader (`parse/chat.ts`): what WhatsApp, KakaoTalk, LINE, Telegram, Discord and IRC programs save, known by the time and the name every message begins with; a heading for each day, under it “[time] name: message” | samples of each; synthetic | A date that can be read two ways (“3/4/26”) is read the way the rest of the conversation decides, and left as written when nothing does. Pictures and files sent are named, not read. |
| Picture | png, jpg, jpeg, webp, gif, bmp, avif, svg | full with a vision model | read as a scanned page by the vision model | synthetic | The picture is drawn for the model at the size its letters are read at: the blank margin around what it draws is cut away (a window's frame or a scroll bar along the edge is not counted), the height of its lines of text is measured, and it is drawn so that a line is 28 pixels high, at most three times as large; a picture with no lines to measure, such as a photograph, is drawn until its shorter side is 1,400 pixels. One too large for the model's window is read in bands cut at blank rows. A picture of a screen is copied for what it shows (a post, its author and time, answers and comments), without the screen's menus, buttons, counts and side boxes; a note number set small and raised after a word is written apart in brackets (`[1,2]`), and the app sets such marks raised again. Without a vision model it is kept as a picture → `needs_ocr`. HEIC is not supported. |
| Photograph of a phone | heic, heif, hif | via converter | `heif-convert` of libheif → JPEG, then as a picture; one taken on its side is turned upright, as is a JPEG | 12 files as phones and cameras wrote them (about 1 s) | Of several pictures in one file, the first is read. Without the program (`HEIF_CONVERT_PATH`) it is accepted and recorded as `unsupported`. |
| TIFF | tif, tiff | via converter | LibreOffice → PDF; each page is read as a scanned page | synthetic (1.2 s) | |
| Visio | vsdx, vsdm, vstx | full | own reader (`parse/visio.ts`): the text of the shapes page by page in the order they stand, and what the arrows join ("Check room → Take payment: free"); the page is drawn by LibreOffice when it is present, for the vision model | 9 files of Apache POI's and Tika's test data | What stands on a background page is left out. |
| Visio 2003–2010, OpenDocument drawing | vsd, vst; odg | via converter (vsd); full (odg) | LibreOffice → ODG; ODG by its own reader (`parse/drawing.ts`), as for Visio | 6 real files (1.6 s); synthetic | |
| ZIP | zip | full | each member is checked and uploaded on its own | synthetic; 200 members in 2 ms | Limits are described under Limits. An archive in an archive is opened in its place, three deep; what is deeper is named and left. One limit holds for all of it together. Names in CP949 (Windows) and decomposed UTF-8 (macOS) are read correctly. 7z, RAR, ALZ, EGG, BZIP2 and XZ are not supported. |
| TAR, GZIP | tar, tgz, gz | full | as for ZIP; one file packed with GZIP is that file | synthetic | |
| Mailbox | mbox | full | each mail in it is taken in as a mail, under its subject | 9 files of Apache Tika's test data; synthetic | Limits as for ZIP. |
| Old Office formats not listed above, other ZIP containers, binaries | | not supported | refused with a reason (`legacyOffice`, `archive`, `format`, `notText`) | | |

Measured without a vision model and without LibreOffice, unless a converter is named. Each file is read in a separate process, which adds about 0.2–0.3 s per file. Converter times include starting a Docker container (about 1 s).

| Real files | Files | Pages or slides | Median | Slowest |
|---|---|---|---|---|
| PDF | 45 (54 MB) | 1,164 | 281 ms | 4.4 s |
| HWP | 10 | 435 | 71 ms | 381 ms |
| HWPX | 3 | 173 | 89 ms | |
| PPTX | 6 | 199 | 181 ms | 2.7 s |
| PPT | 3 | 71 | 58 ms | |

## Files that belong together

Some documents are several files. In an archive, in a folder dropped on the upload page and in the watched folder they are put together by the same rules (`ingest/pack.ts`), so that one document is one source:

- **A note and the pictures it shows.** `![[pump.png]]` and `![Pump](img/pump.png)` take the picture in, found beside the note or by its name anywhere in the pack, as note programs find it. The picture is read and shown where the note has it, and is not a source of its own. One that no note shows is.
- **A web page saved with its folder** (`Page.html` and `Page_files/`): its pictures go into the page; the scripts and styles beside it are left.
- **A paper in LaTeX**: `\input` and `\include`, the list of references (`.bbl`) and the figures go into the main file.
- **The export of a Slack workspace**: a channel is one source, not a file for each of its days, with the names of people where the export has their numbers, and answers under what they answer. After 500 messages the next month begins another.

What was put into another file is what that file was when it came in: a new picture under the same name makes a new version of the note. In the watched folder a picture waits a minute for the note that shows it.

## What a version records

### Extraction status (`document_versions.extraction`)

```json
{ "status": "partial", "reason": "figures_unread",
  "counts": { "pages": 12, "figures_unread": 3, "segments": 40, "tokens": 9000, "passages_flagged": 5, "passages_table_flattened": 4 },
  "unit": "page", "at": { "pages_order_uncertain": [4, 5] },
  "removed": { "furniture": ["- # -", "Quarterly Review #"] },
  "quality": "parse" }
```

The status is one of the following:

| Status | Meaning |
|---|---|
| `ok` | Read whole. |
| `partial` | Read, but something was lost. `reason` names the largest loss; `counts` gives them all. |
| `needs_ocr` | Mostly pictures of text that no model has read: scanned pages, or slides that are only pictures. The version is kept and the pages remain as pictures. It is never an empty source. |
| `encrypted` | Password or DRM protection. |
| `unsupported` | Accepted, but not readable here (`converter_missing`, `transcription_missing`). |
| `failed` | Damaged, over a limit (`timeout`, `memory`), or no text at all (`no_text`). |

Counts cover the following:

- pages with no text (`pages_scanned`, `pages_unread`, `pages_garbled`)
- tables lost (`tables_lost`)
- figures unread (`figures_unread`, `figures_failed`)
- slides that were only pictures (`slides_image_only`, `slides_with_pictures_only`)
- sheets skipped (`sheets_hidden`, `sheets_skipped`), `rows_omitted`, `columns_omitted`, `formulas_uncomputed`
- `bytes_skipped`, `remote_skipped`
- OCR of low quality (`pages_low_quality`)
- `pages_order_uncertain`, `furniture_removed`
- the passage flags described below (`passages_*`)

`at` says where each count happened, as page, slide or sheet numbers (1-based, at most 200 per count); `unit` says which of the three. `removed.furniture` lists the running headers and footers taken out of the text, with digits shown as `#`. They are kept here so that nothing is silently lost.

`quality` says how the passage flags were found:

- `parse`: when the file was read
- `reparse`: by `cli quality backfill`, reading the stored original again
- `stored`: from the stored passages alone, because the original could not be read again
- absent: never looked for

### Processing state (`state`, from the API)

`queued` | `extracting` | `ocr_in_progress` | `ok` | `partial` | `encrypted` | `unsupported` | `failed`.

- The first three come from the pipeline: a parse task waiting or running, and the vision model reading pages.
- The rest come from the extraction status (`needs_ocr` is shown as `partial`).
- No progress percentage is given.

Where they appear:

- `GET /api/documents/:id`: `versions[].state`, `versions[].extraction`, `versions[].error`, `versions[].intake`
- `GET /api/pipeline`: `files[].state`, `files[].extraction`, `files[].intake`

### Intake record (`document_versions.intake`)

The record keeps what the file was when it was taken in:

- `filename` (as sent, not normalised), `bytes`, `sha256`
- `received_at`
- `via` (`upload` | `watch` | `archive` | `mail` | `web`), `uploaded_by`, `source` (path in the watched folder, or a web page's canonical address)
- for `via: web`: `url`, `final_url`, `fetched_at`, `status`, `etag`, `last_modified` (as the server said it, not the date the source changed), `content_type` ([WEB-INTAKE.md](WEB-INTAKE.md)); `same_as` when a page went back to the bytes of an earlier version, which it names
- `container` (the archive or mail it came out of: `kind`, `filename`, `sha256`, `path`)
- `mime` (as sniffed from the bytes), `declared_mime`, `format`

A database trigger refuses any change to it once written. The stored original is never changed either. Versions taken in before the record existed carry `"recorded": "after"`. `uploaded_by` is shown to administrators only.

### Passage flags (`passage_quality`)

Each flag marks one passage, keyed by `(version_id, ordinal)` (the passage's place in its version, as in `version_segments`). Writers and the claims check read them: a number that rests only on a flagged passage is not published as a fact. The names are stable; new ones may be added.

| Group | Flag | Set when |
|---|---|---|
| numbers or table structure not trustworthy | `table_flattened` | a line of three or more numbers, at least half its words, outside any table ("91.9 88.4 102.2") |
| | `table_broken` | the tables of the page could not be read as tables |
| | `value_missing` | spreadsheet cells whose formula has no stored value |
| | `ocr_low_quality` | read from a picture with many characters the reader could not make out |
| text order uncertain | `order_uncertain` | text and label-less numbers stood side by side and were read across, because the parser could not tell whether they form one table |
| not interpreted | `figure_unread` | a picture, chart or scanned page no model has read |
| informational | `from_picture` | transcribed by the vision model from a picture of the page |
| | `from_recording` | what was said in a recording, written down by a transcription service |
| | `from_conversation` | messages people wrote one another: a page tells what they came to, by subject, and owes none of their lines |

`GET /api/documents/:id` returns `segments[].quality`. In the server, use `segmentQuality(segmentIds)` and `versionQuality(versionId)` in `ingest/passage-quality.ts`.

Not detected yet: missing units, signs, decimals and footnotes, except through `table_flattened`. Formulas, and charts drawn as vector paths whose values are not printed, are not interpreted, and nothing flags them unless the page went to the vision model.

### Printed page numbers

`document_versions.page_labels` (text[], 1-based like `page_start`) holds the number each page prints or declares. It comes from the PDF's page labels first. Otherwise it is a number printed alone in the header or footer band, kept only where a neighbouring page has the same offset. It is never guessed.

`version_segments.page_label` is the label of the page a passage starts on, filled by a trigger. A reader shows "p. 18 · 인쇄 16쪽" when the two differ. Only PDFs give printed numbers.

## Before and after an upload

**Check before upload.** `POST /api/collections/:id/preflight` checks a batch before anything is stored. It accepts either:

- multipart `files`, as for an upload, or
- JSON `{"files": [{"name", "size", "sha256"}]}`, which describes files without sending them.

For each file (and each ZIP member or mail attachment) it returns:

- `supported`, with `reason` and `why` (a translated sentence)
- `size`, `format`
- `duplicate`: the same bytes are already in this collection, so the file is not processed again
- `repeated_in_batch`
- `new_version_of`: a candidate by name only; reading the file decides
- `previously_removed`
- `vision` (`pages` | `pictures` | `none` | `unknown`), `converter`
- `notes` (translated sentences)

For the batch it returns:

- the collection and its readers
- `totals`, `vision_available`, `limits`
- `policy`
- `texts.keep`, `texts.write`, `texts.publish`

The texts keep three policies apart: keeping files, writing from them, and publishing. Uploading alone publishes nothing.

**Upload.** `POST /api/collections/:id/upload`: each file gets its own result, and one failing file does not block the rest. Identical bytes are taken once. ZIP members and mail attachments are listed under `results[].members[]`.

**Read again.** A failed or partial file can be read again without uploading it again:

- `POST /api/versions/:id/reparse`: the uploader or an administrator
- `POST /api/admin/versions/:id/reparse` and `POST /api/admin/versions/reparse` with `{statuses?, collection_id?}`
- `cli reparse --retry [status…] [--collection id]`

A version is never queued twice.

**Cancel.** `DELETE /api/versions/:id` takes back an upload that has not become a source.

**Backfill.** `cli quality backfill [--collection id] [--dry-run] [--limit n] [--again] [ver_…]` fills passage flags, extraction status, printed page numbers and missing intake records for versions read before these existed. It reads the stored original again and asks no model. Passage text, keys and ids are not changed. On the development data it processed 64 versions in 62 s; 298 passages in 24 versions were flagged, and 16 PDFs got printed page numbers.

## Limits

All limits are set in `server/src/config.ts` from the environment.

| Setting | Default | What |
|---|---|---|
| `PARSE_MAX_FILE_MB` | 100 | largest file read, and so the largest file an upload accepts (raise `CLIENT_MAX_BODY_SIZE` of the web server with it) |
| `PARSE_TIMEOUT_SECONDS` | 600 | wall-clock time for one reading; the process and its converters are killed |
| `PARSE_MEMORY_MB` | 2048 | heap of the reading process (beyond it: `failed` / `memory`) |
| `PARSE_MAX_UNPACKED_MB` | 200 | total bytes unpacked from one archive |
| `PDF_MAX_PAGES` | 3000 | pages read from one PDF |
| `SHEET_MAX_ROWS` / `SHEET_TAIL_ROWS` | 1000 / 10 | rows of one sheet that pages are written from, and the last rows kept beyond that |
| `SHEET_FOUND_ROWS` | 50,000 | rows of one workbook beyond those, kept to be searched and opened |
| `SHEET_MAX_COLUMNS` / `SHEET_MAX_CELLS` | 100 / 200,000 | columns and cells read from one sheet |
| `ARCHIVE_MAX_FILES` | 200 | files taken from one archive, those of the archives in it among them, and files checked at once |
| `ARCHIVE_MAX_RATIO` | 200 | largest inflation ratio of one member (zip bombs) |
| `MAIL_MAX_ATTACHMENTS` / `MAIL_MAX_PARTS` | 20 / 500 | attachments taken and MIME parts read from one mail |
| `HTML_MAX_NODES` | 2,000,000 | elements read from one page |
| `EPUB_MAX_CHAPTERS` | 2000 | chapters read from one book |
| `SOFFICE_PATH` | unset | LibreOffice; without it, converted formats are `unsupported` |
| `SOFFICE_TIMEOUT_SECONDS` | 180 | one conversion; the process group is killed |
| `HEIF_CONVERT_PATH` | unset | `heif-convert` of libheif, for HEIC photographs; without it they are `unsupported` |
| `TRANSCRIBE_BASE_URL`, `TRANSCRIBE_MODEL` | unset | the transcription service, for recordings and videos; without it they are `unsupported` |
| `TRANSCRIBE_MAX_MB` / `TRANSCRIBE_PART_MINUTES` | 24 / 9 | the most sent in one request, and the length of a recording in one |
| `VISION_MAX_PER_DOCUMENT` | 300 | pictures read by the vision model per version |

Archive handling:

- An archive member is never written to disk under its own name. Path segments `..`, absolute paths and drive letters are removed.
- Encrypted members, members larger than they declare, and members that inflate beyond the ratio are skipped, with a reason.
- Files the operating system made (`__MACOSX`, `.DS_Store`, `Thumbs.db`, `~$` lock files) are left out.

In Docker, LibreOffice runs in a container with memory and process caps (`scripts/soffice-in-docker.sh`). Outside Docker only the timeout applies.

## How to add a parser

1. Add the id to `FileFormat` and an entry to `FORMATS` in `server/src/parse/registry.ts`: `extensions`, `mime`, `reads` (text, tables, pages | slides | sheets, figures), `converter` if LibreOffice does the work, `container` if it is unpacked, and `parse`.
2. Add its detection to `detectFormat` in `server/src/parse/index.ts`: by bytes when the format has a signature, by name only when it is text.
3. Make the parser return `ParsedFile`:
   - tables as `| a | b |` lines with `table: true`
   - headings with `heading`
   - pictures as `figure` lines with their bytes in `media`
   - `page` on every line when the format has pages, slides or sheets
   - what was lost in `stats`, with places through `markAt`
   - lines it knows to be unreliable with `quality`
4. Map new loss counts in `parse/status.ts` (`LOSSES`). Add user-facing warnings to `content/ko.ts` and `content/en.ts`, and refusal reasons to `i18n/*/api.ts`.
5. Add a small synthetic fixture under `server/test/fixtures/formats/` (described in its README), plus tests in `server/test/formats.test.ts`: detection, the reading, the extraction status, and the limits. A converted format also needs the stub converter's output in `fixtures/formats/converted/`.
6. Add a row to this table, with what it was checked on.
