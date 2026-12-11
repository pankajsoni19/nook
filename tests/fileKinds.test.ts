import { describe, expect, test } from "bun:test";
import { bareMime, extensionOf, FILE_KIND_LABELS, FILE_KINDS, fileKindOf, mimeOfPreviewKind, type FileKind } from "../shared/fileKinds";

/** MSG-H (D1610, D1611): a file's kind from its stored type first, the name's last extension as fallback and tie-breaker. MSG-I (D1614): plain text is "text". */

type Row = [mime: string | null, name: string | null, kind: FileKind, why: string];

const SPECIFIC: Row[] = [
  ["application/pdf", "q3.pdf", "pdf", "pdf"],
  ["application/pdf", "q3", "pdf", "pdf without an extension"],
  ["application/msword", "a.doc", "document", "word"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "a.docx", "document", "docx type"],
  ["application/vnd.oasis.opendocument.text", "a.odt", "document", "odt"],
  ["text/markdown", "README.md", "text", "markdown is text (D1614)"],
  ["application/rtf", "a.rtf", "text", "rtf is text (D1614)"],
  ["text/rtf", "a.rtf", "text", "text/rtf"],
  ["application/vnd.apple.pages", "a.pages", "document", "pages stays a document"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "a.xlsx", "spreadsheet", "xlsx type"],
  ["application/vnd.ms-excel", "a.xls", "spreadsheet", "xls"],
  ["application/vnd.oasis.opendocument.spreadsheet", "a.ods", "spreadsheet", "ods"],
  ["text/csv", "a.csv", "spreadsheet", "csv type"],
  ["text/tab-separated-values", "a.tsv", "spreadsheet", "tsv type"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "a.pptx", "presentation", "pptx type"],
  ["application/vnd.ms-powerpoint", "a.ppt", "presentation", "ppt"],
  ["application/vnd.oasis.opendocument.presentation", "a.odp", "presentation", "odp"],
  ["application/vnd.apple.keynote", "a.key", "presentation", "keynote"],
  ["application/x-tar", "a.tar", "archive", "tar"],
  ["application/gzip", "a.tar.gz", "archive", "gzip"],
  ["application/x-7z-compressed", "a.7z", "archive", "7z"],
  ["application/vnd.rar", "a.rar", "archive", "rar"],
  ["audio/mpeg", "song.mp3", "audio", "mp3"],
  ["audio/ogg", "a.ogg", "audio", "ogg"],
  ["video/mp4", "clip.mp4", "video", "mp4"],
  ["video/webm", "clip.webm", "video", "webm"],
  ["application/json", "data.json", "code", "json type"],
  ["text/javascript", "a.js", "code", "js"],
  ["text/html", "a.html", "code", "html"],
  ["text/css", "a.css", "code", "css"],
  ["application/x-sh", "run.sh", "code", "sh"],
  ["application/yaml", "a.yaml", "code", "yaml"],
  ["application/ld+json", "a.jsonld", "code", "+json suffix"],
  ["image/png", "a.png", "image", "png"],
  ["image/svg+xml", "a.svg", "image", "svg stays an image"],
  ["text/richtext", "a", "text", "other text/* is text"]
];

const FALLBACK: Row[] = [
  ["application/octet-stream", "a.docx", "document", "generic type: the extension decides"],
  ["application/octet-stream", "a.xlsx", "spreadsheet", "xlsx by name"],
  ["application/octet-stream", "a.pptx", "presentation", "pptx by name"],
  ["application/octet-stream", "a.zip", "archive", "zip by name"],
  ["application/octet-stream", "a.tgz", "archive", "tgz by name"],
  ["application/octet-stream", "a.ts", "code", "ts by name"],
  ["application/octet-stream", "a.pdf", "pdf", "generic type named .pdf"],
  ["application/octet-stream", "song.flac", "audio", "flac by name"],
  ["application/octet-stream", "a.mov", "video", "mov by name"],
  ["application/octet-stream", "photo.heic", "image", "heic by name"],
  ["", "a.csv", "spreadsheet", "empty type"],
  [null, "a.sql", "code", "no type"],
  [undefined as unknown as null, "a.md", "text", "undefined type"],
  ["application/octet-stream", "server.log", "text", "log by name (D1614)"],
  ["application/octet-stream", "a.rtf", "text", "rtf by name (how the server stores rtf)"],
  ["application/octet-stream", "a.odt", "document", "odt by name stays a document"],
  ["application/octet-stream", "a.doc", "document", "doc by name stays a document"],
  ["binary/octet-stream", "a.7z", "archive", "binary/…"],
  ["application/octet-stream", "Makefile", "other", "no extension"],
  ["application/octet-stream", ".bashrc", "other", "a dot file has no extension"],
  ["application/octet-stream", "trailing.", "other", "a trailing dot is no extension"],
  ["application/octet-stream", "a.unknownext", "other", "unknown extension"],
  ["application/octet-stream", null, "other", "no name"],
  ["application/octet-stream", "invoice.pdf.exe", "other", "double extension: the last one wins"],
  ["application/octet-stream", "backup.tar.gz", "archive", "tar.gz: the last one"],
  ["application/octet-stream", "dir/sub/a.xlsx", "spreadsheet", "a path in the name"]
];

const TIE_BREAK: Row[] = [
  ["text/plain", "notes.txt", "text", "text/plain is text (D1614)"],
  ["text/plain", "notes", "text", "text/plain without a name hint"],
  ["text/plain", "server.log", "text", "text/plain named .log"],
  ["text/plain", "a.docx", "text", "text/plain named .docx is not a word-processor file"],
  ["text/plain", "a.ts", "code", "text/plain named .ts"],
  ["text/plain", "a.json", "code", "text/plain named .json (how the server stores json)"],
  ["text/plain", "a.csv", "spreadsheet", "text/plain named .csv (how the server stores csv)"],
  ["text/plain", "a.tsv", "spreadsheet", "text/plain named .tsv"],
  ["text/plain", "a.md", "text", "text/plain named .md"],
  ["text/plain", "a.pdf", "text", "text/plain named .pdf is not a pdf"],
  ["text/plain", "a.zip", "text", "text/plain named .zip is not an archive"],
  ["text/plain", "a.mp3", "text", "text/plain named .mp3 is not audio"],
  ["application/zip", "a.zip", "archive", "zip"],
  ["application/zip", "a.docx", "document", "office files are zips: docx"],
  ["application/zip", "a.xlsx", "spreadsheet", "office files are zips: xlsx"],
  ["application/zip", "a.pptx", "presentation", "office files are zips: pptx"],
  ["application/zip", "a.odt", "document", "odt is a zip"],
  ["application/zip", "a.pdf", "archive", "a zip named .pdf stays an archive"],
  ["application/zip", "a.exe", "archive", "a zip named .exe stays an archive"],
  ["application/x-zip-compressed", "a.xlsx", "spreadsheet", "windows zip type"],
  ["application/xml", "a.xml", "code", "xml"],
  ["application/xml", "feed", "code", "xml without a name hint"],
  ["text/xml", "a.xlsx", "spreadsheet", "office xml by name"],
  ["application/xml", "a.mp4", "code", "xml named .mp4 is not video"],
  ["text/x-python", "a.py", "code", "text/x-…"],
  ["text/x-c", "a", "code", "text/x-… without a name"],
  ["text/x-shellscript", "a.md", "text", "text/x-… named .md"],
  ["text/x-log", "a.log", "text", "text/x-log named .log"],
  ["text/x-shellscript", "a.docx", "code", "text/x-… named .docx is not a document"],
  ["text/x-markdown", "a.md", "text", "a known text/x-… type is specific"],
  ["text/x-csv", "a.csv", "spreadsheet", "text/x-csv is a spreadsheet"],
  ["text/x-foo", "a.zip", "code", "text/x-… named .zip is not an archive"]
];

/** T814: a specific stored type is never overridden by a friendlier-looking extension. */
const T814: Row[] = [
  ["application/x-msdownload", "report.pdf", "other", "an executable named .pdf"],
  ["application/x-msdownload", "invoice.pdf.exe", "other", "double extension"],
  ["application/x-executable", "budget.xlsx", "other", "an executable named .xlsx"],
  ["application/pdf", "invoice.pdf.exe", "pdf", "a real pdf with a scary name is still a pdf (the full name stays visible)"],
  ["image/png", "notes.txt", "image", "a stored image type wins over .txt"],
  ["audio/mpeg", "a.pdf", "audio", "audio named .pdf"],
  ["video/mp4", "a.zip", "video", "video named .zip"],
  ["application/pdf", "a.docx", "pdf", "pdf named .docx"],
  ["application/vnd.ms-excel", "a.exe", "spreadsheet", "the type, not the name"],
  ["application/x-unknown-thing", "a.docx", "other", "an unknown specific type is other"]
];

const NORMALISING: Row[] = [
  ["APPLICATION/PDF", "A.PDF", "pdf", "upper case type"],
  ["text/plain; charset=utf-8", "a.csv", "spreadsheet", "parameters ignored (as the server stores text)"],
  ["Text/Plain ; charset=UTF-8", "A.TS", "code", "case and spaces"],
  ["application/octet-stream", "REPORT.XLSX", "spreadsheet", "upper case extension"],
  ["  application/pdf  ", "x", "pdf", "spaces around the type"]
];

/**
 * D1612: a composer chip (the browser's declared type) and its sent row (the server's stored type) show the same kind.
 * [declared, stored, name, kind]
 */
const OCTET = "application/octet-stream", TEXT = "text/plain; charset=utf-8";
const CHIP_AND_SENT: Array<[declared: string, stored: string, name: string, kind: FileKind]> = [
  ["text/vnd.trolltech.linguist", OCTET, "app.ts", "code"],
  ["video/mp2t", OCTET, "app.ts", "code"],
  ["application/x-typescript", OCTET, "app.ts", "code"],
  ["text/csv", TEXT, "numbers.csv", "spreadsheet"],
  ["application/json", TEXT, "data.json", "code"],
  ["text/markdown", TEXT, "README.md", "text"],
  // MSG-I (D1614): text files (the server stores .txt, .md and .log it can read as text/plain; .rtf as octet).
  ["text/plain", TEXT, "notes.txt", "text"],
  ["", TEXT, "server.log", "text"],
  ["text/x-log", TEXT, "server.log", "text"],
  ["application/rtf", OCTET, "letter.rtf", "text"],
  ["application/msword", OCTET, "a.doc", "document"],
  ["application/vnd.oasis.opendocument.text", OCTET, "a.odt", "document"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", OCTET, "a.docx", "document"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", OCTET, "a.xlsx", "spreadsheet"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", OCTET, "a.pptx", "presentation"],
  ["application/vnd.ms-excel.sheet.macroenabled.12", OCTET, "a.xlsm", "spreadsheet"],
  ["application/vnd.ms-word.document.macroenabled.12", OCTET, "a.docm", "document"],
  ["application/vnd.ms-powerpoint.presentation.macroenabled.12", OCTET, "a.pptm", "presentation"],
  ["application/zip", OCTET, "bundle.zip", "archive"],
  ["application/x-zip-compressed", OCTET, "bundle.zip", "archive"],
  ["", OCTET, "thing.xyz", "other"],
  ["", OCTET, "notes", "other"],
  ["application/pdf", "application/pdf", "brief.pdf", "pdf"],
  ["image/png", "image/png", "photo.png", "image"],
  ["audio/mpeg", "audio/mpeg", "song.mp3", "audio"],
  ["video/mp4", "video/mp4", "clip.mp4", "video"]
];

/** D1612: unmapped `text/*` and `video/mp2t` are ambiguous, the extension picks only among their honest kinds. */
const AMBIGUOUS_MORE: Row[] = [
  ["text/vnd.trolltech.linguist", "a.ts", "code", "an unmapped text type named .ts"],
  ["text/vnd.trolltech.linguist", "a.csv", "spreadsheet", "an unmapped text type named .csv"],
  ["text/vnd.trolltech.linguist", "a.pdf", "text", "an unmapped text type named .pdf is not a pdf"],
  ["text/vnd.trolltech.linguist", "a.exe", "text", "an unmapped text type, unknown extension"],
  ["video/mp2t", "a.tsx", "code", "mp2t named .tsx"],
  ["video/mp2t", "a.mts", "code", "mp2t named .mts"],
  ["video/mp2t", "a.cts", "code", "mp2t named .cts"],
  ["video/mp2t", "a.js", "video", "mp2t named .js stays video (only the .ts family)"],
  ["video/mp2t", "a.pdf", "video", "mp2t named .pdf stays video"],
  ["video/mp2t", "capture", "video", "mp2t with no extension"],
  ["application/vnd.ms-excel.sheet.binary.macroenabled.12", "a.exe", "spreadsheet", "vendor excel type, the type wins"],
  ["application/vnd.ms-word.template.macroenabled.12", "a.dotm", "document", "vendor word template"],
  ["application/vnd.ms-powerpoint.slideshow.macroenabled.12", "a.ppsm", "presentation", "vendor powerpoint slideshow"]
];

describe("fileKindOf (D1611)", () => {
  test("D1612: a chip's kind (declared type) equals its sent row's kind (stored type)", () => {
    for (const [declared, stored, name, kind] of CHIP_AND_SENT) {
      expect({ name, declared, chip: fileKindOf(declared, name) }).toEqual({ name, declared, chip: kind });
      expect({ name, stored, sent: fileKindOf(stored, name) }).toEqual({ name, stored, sent: kind });
    }
  });

  test("D1612: unmapped text, mp2t and Microsoft vendor types", () => {
    for (const [mime, name, kind, why] of AMBIGUOUS_MORE) expect({ why, kind: fileKindOf(mime, name) }).toEqual({ why, kind });
  });

  for (const [group, rows] of [["specific types", SPECIFIC], ["generic type: the extension decides", FALLBACK], ["ambiguous types: the extension breaks the tie", TIE_BREAK], ["T814: a label only, a specific type is not overridden", T814], ["case and parameters", NORMALISING]] as const) {
    test(group, () => {
      for (const [mime, name, kind, why] of rows) expect({ why, kind: fileKindOf(mime, name) }).toEqual({ why, kind });
    });
  }

  test("every kind has an accessible name; other reads as File", () => {
    expect(FILE_KINDS.map((kind) => FILE_KIND_LABELS[kind])).toEqual(["PDF", "Document", "Text", "Spreadsheet", "Presentation", "Archive", "Audio", "Video", "Code", "Image", "File"]);
  });

  test("helpers: the bare type and the last extension", () => {
    expect(bareMime("Text/Plain; charset=utf-8")).toBe("text/plain");
    expect(bareMime(null)).toBe("");
    expect(extensionOf("a.tar.gz")).toBe("gz");
    expect(extensionOf("notes")).toBe("");
    expect(extensionOf(".env")).toBe("");
    expect(extensionOf("C:\\x\\Report.PDF")).toBe("pdf");
  });

  test("a search hit's preview kind stands for the stored type's family", () => {
    expect(fileKindOf(mimeOfPreviewKind("pdf"), "a.exe")).toBe("pdf");
    expect(fileKindOf(mimeOfPreviewKind("text"), "a.csv")).toBe("spreadsheet");
    expect(fileKindOf(mimeOfPreviewKind("text"), "a.pdf")).toBe("text");
    expect(fileKindOf(mimeOfPreviewKind("text"), "notes.txt")).toBe("text");
    expect(fileKindOf(mimeOfPreviewKind("audio"), "a.zip")).toBe("audio");
    expect(fileKindOf(mimeOfPreviewKind("video"), "a")).toBe("video");
    expect(fileKindOf(mimeOfPreviewKind("image"), "a")).toBe("image");
    expect(fileKindOf(mimeOfPreviewKind("none"), "a.docx")).toBe("document");
    expect(fileKindOf(mimeOfPreviewKind(null), "a.pdf.exe")).toBe("other");
  });
});
