# File formats

What this server reads, how it reads each format, what it records when the reading is incomplete, and the limits that keep a hostile file from holding the worker. The list of accepted formats comes from one registry (`server/src/parse/registry.ts`). The upload form (`GET /api/formats`), the watched folder and this table are all built from it, so no format can be accepted unless a parser reads it.

Words follow [GLOSSARY.md](GLOSSARY.md): a **source** (자료) has **versions** (자료 버전), which are cut into **passages** (근거 구간), and sources sit in a **collection** (자료 묶음).

## Support

Each format has one of four statuses:

- **full**: read natively and checked on real files.
- **partial**: read natively, with the known gaps listed in the table.
- **via converter**: LibreOffice converts the file to an OOXML or PDF file, which the native parser then reads. Without LibreOffice the file is accepted and its version is recorded as `unsupported` / `converter_missing`.
- **not supported**: refused at upload with a reason.

"Checked on" means the files the parser was run on and its results inspected; "synthetic" means small files made for the tests (`server/test/fixtures/formats/`).

| Format | Extensions | Status | How | Checked on | Known limits |
|---|---|---|---|---|---|
| PDF | pdf | full | pdf.js: text by columns, tables found from ruling lines and, with the layout service (`LAYOUT_BASE_URL`), tables printed without them, found by a layout model and filled with the page's own text; pictures, outline | 45 real PDFs, 1,164 pages (regulations, analyst reports) | A page without a text layer, or with garbled text (fonts without a usable character map, text drawn as outlines), is sent to the vision model page by page. Text is garbled when a third of its characters are ones no document writes: private-use code points, Latin-1 letters standing for the bytes of CP949, or, when a map sends glyph numbers to arbitrary code points, letters of a dozen unused scripts and symbols in one word. It is judged font by font: a garbled font's text is dropped, and a page that loses a tenth of its text that way is read from its picture. A page turned on its side (`/Rotate` 90 or 270, as some book printers set every page) is read as it is shown: its text, rulings and pictures are taken into the space of the page set upright. Text set in two columns is read down each column. Running headers above them, full-width parts such as a title, abstract or footer, and tables and pictures that cross the gutter are read across. Two tables side by side are read one after the other. A narrow sidebar beside the text (an analyst's name, a rating, the price, as reports set their first page) is read on its own, before the text; it is told from labels beside values, as on a form, because its lines keep a spacing of their own and the text beside it is wide and starts at one edge. A line that ends in three figures or more is a row of a table printed without rules, and the line under it is never run into it. Nor is a line set with wide gaps inside it (a heading beside the company's name, two titles side by side) run into the line before or after it. Under a head of three periods or more (2024, 2026F, 1Q26), two rows or more, each a label and exactly as many figures, are kept as that table's rows; two statements printed side by side under one line of two heads stay side by side. When one side is numbers without labels (one table, or a column beside a table) the page is read across and flagged `order_uncertain`. A text run printed across a ruling between table cells is cut at the space where the ruling falls. The lines of a cell that wrapped are joined by how the table broke its lines: the room a line had is its column's width less the margin its lines keep from the rulings (for a centred column, the widest line's), and a table most of whose wrapped lines (between two Hangul or Chinese letters) stop short of their room by a space and a letter breaks by words, so a line there ended a word unless the word was too long for a line of its own; one whose wrapped lines are mostly filled to the last letter breaks anywhere, and the body text's inference decides, except that two words of two letters or more the document writes on their own elsewhere stay two words. A column too narrow for three letters holds no word whole (a label set a letter to a line), so its breaks join. A line printed at another size than the one above it (a small number over a name) is another unit, a line that opens an item stands apart, and a Latin word goes by the hyphen rule. A name broken over two lines of a narrow cell is one name again, and a title that wrapped where its words end keeps its spaces. A chart or diagram drawn with lines is not taken for a table: a grid whose numbers sit on its lines (axis ticks), lines that run off the page, far more strokes than a grid of its size needs, or a cluster of four or more small boxes with a word or two each, becomes a picture whose words (title, axis and legend labels) are its caption, flagged `figure_unread` unless the vision model reads it. Number rows whose table was lost are flagged `table_flattened`. Running headers and footers are lines repeated at the top or bottom of at least 40% of the pages. Headers that alternate between facing pages (the company on one side, the analyst on the other) are counted on each side; a header of two lines is taken whole when its second line keeps its place on every page; a line that only ends its column, such as “자료: …” under the last chart, is kept unless it too keeps its place. A header's words set again as a title (the company over its financial statements) stay in the text but do not name the passage. Words drawn twice in the same place (a heading printed again over itself, a page drawn over its template) are read once. Lines of text broken where the page ends them are joined by what the document writes where no line breaks it: two halves the document writes as one word elsewhere are one word, two words it writes one after the other are two, and two words each written on its own are two when words open with the second's first letter more often than they hold it. A heading printed larger than the text that wrapped is one heading again where its next line opens with a word that would not have fitted in the room its line left, and is spaced there when that room held a letter or more. A table of contents is taken out wherever it stands: three entries or more one after another, each a name, leader dots (an ellipsis counted as three) and a page, with the first lines of entries that wrapped, and under a contents marker the run of chapter and article names it lists without a page, as far as the last one printed again in the body. A document is cut as a regulation only from articles that run in order (제1조, 제2조, …); one that quotes articles as it reasons (a book of rulings) is cut by its numbered headings, a number set straight against the word after it ("3.단시간근무자") included. Numbered headings are set at the depth their numbers say: a run starting again at 1 under an item that has text lies within it, the next number goes back beside the item it follows, a chapter holds the items numbered in it, and a heading printed larger may be long. Notes printed at the foot of a page (small print opening with a note's mark) are moved to where the paragraph above them ends, when that paragraph runs on to the next page; a picture set inside a sentence (the line after it opening with a particle, or the two halves a word the document writes whole) is moved the same way, and a table's head printed again over its rest on a new page is taken out. A date broken after its month ("(대법원 1992. 7." / "28. 선고") goes on with its day. A heading printed three times or more in one file is a banner over each part ("COMPANY UPDATE" over every company's note): a passage it would name is named by the title printed on its page. Encrypted → `encrypted`. At most `PDF_MAX_PAGES` pages. |
| HWP 5 | hwp | full | the HWP engine (rhwp): paragraphs, tables, pictures, text boxes and groups of them (as deep as boxes go in boxes, a table in a box kept a table), footnotes after the paragraph that calls them, endnotes at the end where they are printed | 10 real files, 435 pages; 316 files of rhwp's samples, 97.9% of their printed lines (`server/bench/formats.ts`) | A line the engine's own text export has that the structured reading did not reach (a box set in a table's cell) is put back after the last line of the export the reading has. An equation in a paragraph of the text is read where it stands, written as a formula is typed in running text ("(a+b)/c", "x^2", "√5", `parse/equation.ts`); one in a note or a text box is not. A password-protected file → `encrypted`. A `.hwp` that is HWPML inside (XML, as the national law database exports acts) is read the same, with the tables it holds as pictures. "Distribution" HWP (배포용 문서) has not been checked on a real file. |
| HWPX | hwpx | full | the HWP engine, as HWP 5 | 3 real files, 173 pages; 227 files of rhwp's samples, 97.4% of their printed lines | As HWP 5. |
| HWP 3.0 | hwp (old signature) | full | the HWP engine, as HWP 5; LibreOffice → DOCX, where there is one, for a file the engine reads nothing of | 22 files of rhwp's samples, every printed line | |
| Word | docx, docm, dotx, dotm | full | mammoth for the text, headings, lists, tables and pictures; charts as the tables of their numbers, where they stand (`parse/chart.ts`); each distinct paragraph of the headers and footers once, ahead of the text, page-number fields left out | 130 files of Apache POI's test data: body 100%, headers and footers 94%, text boxes 100% of their text | A text box mammoth passes over (a shape in a group, an ellipse) is put back after the paragraph it is anchored in. Comments are not read. A document nested deeper than mammoth follows (a table in a cell hundreds of times over) is read paragraph by paragraph, without its structure (`textOnly`). Equations and a chart of the newer kind (chartex) are not read. Password-protected Office files are refused at upload (`encrypted`). |
| Word 97–2003 | doc, dot | via converter | LibreOffice → DOCX | synthetic (1.3 s with the Docker wrapper) | |
| OpenDocument text | odt, ott | via converter | LibreOffice → DOCX | synthetic (1.3 s) | |
| RTF | rtf | via converter | LibreOffice → DOCX | synthetic (1.1 s) | |
| PowerPoint | pptx, pptm, ppsx, potx | full | own parser; slides drawn by LibreOffice when it is present, for the vision model | 6 real decks, 199 slides; 89 decks of Apache POI's test data, 99.9% of their slides' text | A slide without a title is named by its most prominent text: the largest print towards the top, a title set over two lines or two boxes joined, a section name every other slide repeats passed over, a row of three items or more taken for a list. What most slides repeat in the same place (the deck's name, a page number) is taken out of the text and kept in `removed.furniture`; the deck's name stays once, on the first slide, and is taken for the title when there is no title slide. A chart is named by its title, or by the caption centred under or over it; figures typed over it (the totals over stacked bars) and its short labels are kept as lines of their own, and a chart that draws a table on the same slide is named, not read twice. List levels are marked “-”, “◦”, “▪”, “·”. Speaker notes come last. Without LibreOffice, slides that are only pictures stay unread → `needs_ocr` / `slides_image_only`. |
| PowerPoint 97–2003 | ppt, pps, pot | full | own parser (OLE) | 3 real decks, 71 slides | |
| OpenDocument slides | odp, otp | via converter | LibreOffice → PPTX | synthetic (1.3 s) | |
| Keynote | key | not supported | | | LibreOffice's import was not verified. |
| Excel | xlsx, xlsm, xltx, xltm | full | own parser: sheets become headings, cells become table rows as displayed (number formats, merged cells); a sheet's name is never taken for the file's title, the title in its properties is. After a sheet's rows, in their order on the sheet: its charts as the tables of their numbers, its text boxes, the notes on its cells (a threaded comment's thread in place of the note Excel writes for it, the author's name taken off), and its pictures, read as a document's are (`parse/sheet-extras.ts`) | synthetic; 50,000 rows in 33 ms; 350 workbooks of Apache POI's test data: text boxes 99.6%, notes 94% | Hidden sheets are skipped and counted. Formulas with no stored value read as empty (`value_missing`). Rows beyond `SHEET_MAX_ROWS` are summarised (first rows, last `SHEET_TAIL_ROWS`, and a note). XLSB is not supported. |
| Excel 97–2003 | xls, xlt | via converter | LibreOffice → XLSX | synthetic (1.2 s) | As for XLSX. |
| OpenDocument sheet | ods, ots | via converter | LibreOffice → XLSX | synthetic (1.4 s) | As for XLSX. |
| CSV / TSV | csv, tsv, tab | full | own parser: encoding sniffed (BOM, UTF-8, CP949/EUC-KR), delimiter sniffed | synthetic; 200,000 rows (9 MB) in 152 ms | Same row caps as a sheet. |
| Web page | html, htm, xhtml, shtml | full | main text, headings, tables; scripts, styles, navigation and form controls dropped | synthetic | Remote pictures and links are **never fetched**; they are counted (`remote_skipped`). Pictures embedded as data: URIs are read. Only web intake follows links, under a web source's rules ([WEB-INTAKE.md](WEB-INTAKE.md)). |
| Saved web page | mht, mhtml | full | MIME parts → HTML; embedded pictures | synthetic | |
| Mail | eml | full | From/To/Cc/Date/Subject as a header block; body (HTML or text); each attachment becomes an upload of its own | synthetic | Remote content is not fetched. Pictures under 20 KB (logos, icons) are skipped. At most `MAIL_MAX_ATTACHMENTS` attachments and `MAIL_MAX_PARTS` parts. Outlook .msg is not supported. |
| EPUB | epub | full | chapters in spine order, as HTML | synthetic | DRM-protected books → `encrypted`. |
| Markdown / text | md, markdown, txt, text | full | encoding sniffed as for CSV | real and synthetic | |
| Picture | png, jpg, jpeg, webp, gif, bmp | full with a vision model | read as a scanned page by the vision model | synthetic | The picture is drawn for the model at the size its letters are read at: the blank margin around what it draws is cut away (a window's frame or a scroll bar along the edge is not counted), the height of its lines of text is measured, and it is drawn so that a line is 28 pixels high, at most three times as large; a picture with no lines to measure, such as a photograph, is drawn until its shorter side is 1,400 pixels. One too large for the model's window is read in bands cut at blank rows. A picture of a screen is copied for what it shows (a post, its author and time, answers and comments), without the screen's menus, buttons, counts and side boxes; a note number set small and raised after a word is written apart in brackets (`[1,2]`), and the app sets such marks raised again. Without a vision model it is kept as a picture → `needs_ocr`. HEIC is not supported. |
| TIFF | tif, tiff | via converter | LibreOffice → PDF; each page is read as a scanned page | synthetic (1.2 s) | |
| ZIP | zip | full | each member is checked and uploaded on its own | synthetic; 200 members in 2 ms | Limits are described under Limits. Nested archives are not opened. Names in CP949 (Windows) and decomposed UTF-8 (macOS) are read correctly. 7z, RAR, ALZ and EGG are not supported. |
| Old Office formats not listed above, other ZIP containers, binaries | | not supported | refused with a reason (`legacyOffice`, `archive`, `format`, `notText`) | | |

Measured without a vision model and without LibreOffice, unless a converter is named. Each file is read in a separate process, which adds about 0.2–0.3 s per file. Converter times include starting a Docker container (about 1 s).

| Real files | Files | Pages or slides | Median | Slowest |
|---|---|---|---|---|
| PDF | 45 (54 MB) | 1,164 | 281 ms | 4.4 s |
| HWP | 10 | 435 | 71 ms | 381 ms |
| HWPX | 3 | 173 | 89 ms | |
| PPTX | 6 | 199 | 181 ms | 2.7 s |
| PPT | 3 | 71 | 58 ms | |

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
| `unsupported` | Accepted, but not readable here (`converter_missing`). |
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

`GET /api/documents/:id` returns `segments[].quality`. In the server, use `segmentQuality(segmentIds)` and `versionQuality(versionId)` in `ingest/passage-quality.ts`.

Not detected yet: missing units, signs, decimals and footnotes, except through `table_flattened`. Formulas and charts drawn as vector paths are not interpreted, and nothing flags them unless the page went to the vision model.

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
| `SHEET_MAX_ROWS` / `SHEET_TAIL_ROWS` | 1000 / 10 | rows read from one sheet, and the last rows kept beyond that |
| `SHEET_MAX_COLUMNS` / `SHEET_MAX_CELLS` | 100 / 200,000 | columns and cells read from one sheet |
| `ARCHIVE_MAX_FILES` | 200 | files taken from one archive, and files checked at once |
| `ARCHIVE_MAX_RATIO` | 200 | largest inflation ratio of one member (zip bombs) |
| `MAIL_MAX_ATTACHMENTS` / `MAIL_MAX_PARTS` | 20 / 500 | attachments taken and MIME parts read from one mail |
| `HTML_MAX_NODES` | 2,000,000 | elements read from one page |
| `EPUB_MAX_CHAPTERS` | 2000 | chapters read from one book |
| `SOFFICE_PATH` | unset | LibreOffice; without it, converted formats are `unsupported` |
| `SOFFICE_TIMEOUT_SECONDS` | 180 | one conversion; the process group is killed |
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
