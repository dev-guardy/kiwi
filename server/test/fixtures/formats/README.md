# Format fixtures

Small synthetic files for `test/formats.test.ts` and `test/archive.test.ts`. Every name,
unit and number in them is invented; nothing here was downloaded.

- `sample.*`, `scanned.pdf`, `odd-text.pdf`, `sample.tiff`, `signature-only.hwp3`: written
  by scripts (Python's zipfile for the ZIP-based formats, a canvas for the pictures, PDF
  objects written by hand).
- `sample.doc`, `sample.xls`, `encrypted.pdf` (password "test"): `sample.odt` and
  `sample.ods` converted once by LibreOffice 7.4.
- `uncalculated.xlsx`: written by openpyxl, which stores formulas and not their results. One
  of them uses a function LibreOffice 7.4 does not know.
- `converted/<ext>.<target>`: what LibreOffice 7.4 made of the matching `sample.*` file
  (`converted/xlsx.xlsx`: of `uncalculated.xlsx`, calculated).
  `stub-soffice.sh` copies these instead of converting, so the tests need no LibreOffice.
  `converted/hwp.docx` is a copy of `odt.docx`: no program writes HWP 3.0 any more, so the
  HWP 3.0 path is tested for its plumbing only.
