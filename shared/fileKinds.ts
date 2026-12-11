/**
 * A file's kind for its icon (D1610, D1611, D1614: plain text is "text", word-processor files "document"): pure, client and server alike.
 *
 * T814: the kind is a LABEL ONLY. It picks an icon and its accessible name; it never decides how a file
 * is served, opened or previewed (downloads keep their stored content type and disposition, and which
 * attachments render as images is decided elsewhere, by the stored type).
 *
 * Precedence: the stored MIME type first. The file name's extension (the last one: `a.pdf.exe` is `exe`)
 * is the fallback when the type is missing or generic (`application/octet-stream`, empty, `binary/…`),
 * and the tie-breaker for an ambiguous type (`text/plain` and any other unmapped `text/*`, `application/zip`,
 * XML, `text/x-…`, `video/mp2t`), where it may only pick among the kinds that type can honestly be. That keeps a
 * composer chip (the browser's declared type) and its sent row (the server's stored type) on the same kind
 * (D1612): Chrome on Linux declares `.ts` as `text/vnd.trolltech.linguist`, other systems as `video/mp2t`. A specific stored type is never overridden by
 * a friendlier-looking extension (`application/x-msdownload` named `report.pdf` is `other`).
 */

export type FileKind = "pdf" | "document" | "text" | "spreadsheet" | "presentation" | "archive" | "audio" | "video" | "code" | "image" | "other";

export const FILE_KINDS: readonly FileKind[] = ["pdf", "document", "text", "spreadsheet", "presentation", "archive", "audio", "video", "code", "image", "other"];

/** The accessible name of each kind (read before the file name). */
export const FILE_KIND_LABELS: Record<FileKind, string> = {
  pdf: "PDF", document: "Document", text: "Text", spreadsheet: "Spreadsheet", presentation: "Presentation", archive: "Archive",
  audio: "Audio", video: "Video", code: "Code", image: "Image", other: "File"
};

const byExtension = (groups: Partial<Record<FileKind, string>>) => {
  const map = new Map<string, FileKind>();
  for (const [kind, list] of Object.entries(groups) as Array<[FileKind, string]>) for (const ext of list.split(" ")) map.set(ext, kind);
  return map;
};

const EXTENSIONS = byExtension({
  pdf: "pdf",
  // D1614: word-processor files are documents; plain and lightly marked-up text is its own kind.
  document: "doc docx docm dot dotx odt ott pages",
  text: "txt text md markdown mdown rtf log tex",
  spreadsheet: "xlsx xlsm xls xlt xltx ods ots csv tsv numbers",
  presentation: "pptx pptm ppt pps ppsx pot potx odp otp key",
  archive: "zip tar gz tgz bz2 tbz tbz2 xz txz 7z rar zst",
  audio: "mp3 wav ogg oga opus flac m4a aac aiff aif weba mid midi",
  video: "mp4 m4v mov webm mkv avi wmv mpg mpeg ogv 3gp",
  code: "ts tsx mts cts js jsx mjs cjs json jsonc json5 yaml yml toml ini xml xsd xsl html htm xhtml css scss sass less sh bash zsh fish ps1 bat sql py rb go rs java kt kts c h cc cpp cxx hpp cs php swift scala lua pl pm r dart vue svelte graphql gql proto",
  image: "png jpg jpeg gif webp svg bmp tif tiff heic heif avif ico"
});

const TYPES = new Map<string, FileKind>([
  ["application/pdf", "pdf"],
  ["application/msword", "document"], ["application/rtf", "text"], ["text/rtf", "text"], ["text/markdown", "text"], ["text/x-markdown", "text"],
  ["application/vnd.oasis.opendocument.text", "document"], ["application/vnd.apple.pages", "document"],
  ["text/csv", "spreadsheet"], ["text/x-csv", "spreadsheet"], ["application/csv", "spreadsheet"], ["text/tab-separated-values", "spreadsheet"],
  ["application/vnd.ms-excel", "spreadsheet"], ["application/vnd.oasis.opendocument.spreadsheet", "spreadsheet"], ["application/vnd.apple.numbers", "spreadsheet"],
  ["application/vnd.ms-powerpoint", "presentation"], ["application/vnd.oasis.opendocument.presentation", "presentation"], ["application/vnd.apple.keynote", "presentation"],
  ["application/x-tar", "archive"], ["application/gzip", "archive"], ["application/x-gzip", "archive"], ["application/x-bzip2", "archive"], ["application/x-xz", "archive"],
  ["application/x-7z-compressed", "archive"], ["application/vnd.rar", "archive"], ["application/x-rar-compressed", "archive"], ["application/x-compressed-tar", "archive"], ["application/zstd", "archive"],
  ["application/json", "code"], ["application/ld+json", "code"], ["text/javascript", "code"], ["application/javascript", "code"], ["application/typescript", "code"], ["application/x-typescript", "code"],
  ["text/css", "code"], ["text/html", "code"], ["application/xhtml+xml", "code"], ["application/x-sh", "code"], ["application/sql", "code"],
  ["application/yaml", "code"], ["application/x-yaml", "code"], ["text/yaml", "code"], ["application/toml", "code"]
]);

/** Office Open XML: the subtype names the kind (`…wordprocessingml.document`, `…spreadsheetml.sheet`, `…presentationml.presentation`). */
const OOXML: Array<[string, FileKind]> = [["wordprocessingml", "document"], ["spreadsheetml", "spreadsheet"], ["presentationml", "presentation"]];

/**
 * Ambiguous types: their own kind, and the kinds an extension may pick instead (the tie-breaker).
 * `text/plain` may be a `.csv` or a `.ts`; a zip may be an office file (they are zips); XML may be code or an office XML file.
 */
type Ambiguous = { kind: FileKind; extensionMay: ReadonlySet<FileKind>; onlyExtensions?: ReadonlySet<string> };
const AMBIGUOUS = new Map<string, Ambiguous>([
  ["text/plain", { kind: "text", extensionMay: new Set<FileKind>(["text", "spreadsheet", "code"]) }],
  ["application/zip", { kind: "archive", extensionMay: new Set<FileKind>(["archive", "document", "spreadsheet", "presentation"]) }],
  ["application/x-zip-compressed", { kind: "archive", extensionMay: new Set<FileKind>(["archive", "document", "spreadsheet", "presentation"]) }],
  ["application/xml", { kind: "code", extensionMay: new Set<FileKind>(["code", "document", "spreadsheet", "presentation"]) }],
  ["text/xml", { kind: "code", extensionMay: new Set<FileKind>(["code", "document", "spreadsheet", "presentation"]) }],
  // An MPEG transport stream shares `.ts` with TypeScript: only the TypeScript extensions make it code.
  ["video/mp2t", { kind: "video", extensionMay: new Set<FileKind>(["video", "code"]), onlyExtensions: new Set(["ts", "tsx", "mts", "cts"]) }]
]);
/** Any other `text/*` with no mapping of its own (`text/vnd.trolltech.linguist`, `text/richtext`…): plain text in effect. */
const TEXT_OTHER: Ambiguous = AMBIGUOUS.get("text/plain")!;
/** `text/x-…` (text/x-python, text/x-log…): code unless the extension says text or a spreadsheet. */
const TEXT_X: Ambiguous = { kind: "code", extensionMay: new Set<FileKind>(["code", "text", "spreadsheet"]) };

/** Microsoft's macro-enabled and template variants (`application/vnd.ms-excel.sheet.macroenabled.12`…). */
const MS_VENDOR: Array<[string, FileKind]> = [["application/vnd.ms-excel.", "spreadsheet"], ["application/vnd.ms-word.", "document"], ["application/vnd.ms-powerpoint.", "presentation"]];

/** A type that says nothing about the bytes. */
const isGeneric = (type: string) => type === "" || type === "application/octet-stream" || type === "application/unknown" || type.startsWith("binary/");

/** The bare type: lower case, parameters after `;` dropped. */
export const bareMime = (mime: string | null | undefined) => (mime ?? "").split(";")[0]!.trim().toLowerCase();

/** The last extension of a name, lower case, without the dot (`a.tar.gz` → `gz`; `.bashrc` and `notes` → ""). */
export function extensionOf(name: string | null | undefined) {
  const base = (name ?? "").trim().split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

const kindOfExtension = (name: string | null | undefined): FileKind => EXTENSIONS.get(extensionOf(name)) ?? "other";

/** The kind a specific type names on its own, or null when this module does not know it. */
function kindOfType(type: string): FileKind | null {
  const known = TYPES.get(type);
  if (known) return known;
  if (type.startsWith("application/vnd.openxmlformats-officedocument.")) return OOXML.find(([part]) => type.includes(`.${part}.`))?.[1] ?? null;
  const vendor = MS_VENDOR.find(([prefix]) => type.startsWith(prefix));
  if (vendor) return vendor[1];
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (type.endsWith("+json") || type.endsWith("+xml")) return "code";
  return null;
}

/**
 * The stored type a preview kind stands for, where only the preview kind travels (a search hit's files):
 * the server sets both at upload from the bytes, so "pdf" is `application/pdf`, "text" is `text/plain`,
 * and "none" is the generic type (the name decides).
 */
export const mimeOfPreviewKind = (kind: string | null | undefined) =>
  kind === "pdf" ? "application/pdf" : kind === "text" ? "text/plain" : kind === "image" || kind === "audio" || kind === "video" ? `${kind}/*` : null;

/** The kind of a file from its stored MIME type and its name (see the module comment for the precedence). */
export function fileKindOf(mime: string | null | undefined, name: string | null | undefined): FileKind {
  const type = bareMime(mime);
  if (isGeneric(type)) return kindOfExtension(name);
  const unmappedText = type.startsWith("text/") && !TYPES.has(type);
  const ambiguous = AMBIGUOUS.get(type) ?? (unmappedText ? (type.startsWith("text/x-") ? TEXT_X : TEXT_OTHER) : undefined);
  if (ambiguous) {
    const extension = extensionOf(name);
    const fromName = kindOfExtension(name);
    const allowed = !ambiguous.onlyExtensions || ambiguous.onlyExtensions.has(extension);
    return allowed && ambiguous.extensionMay.has(fromName) ? fromName : ambiguous.kind;
  }
  return kindOfType(type) ?? "other";
}
