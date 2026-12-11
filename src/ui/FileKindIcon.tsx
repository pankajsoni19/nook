import { File, FileArchive, FileAudio, FileCode, FileImage, FilePenLine, FileSpreadsheet, FileText, FileType, FileVideo, Presentation, type LucideIcon } from "lucide-react";
import { FILE_KIND_LABELS, type FileKind } from "../../shared/fileKinds";

/**
 * The icon of each kind (D1611): the app's own lucide set, one colour (the caller's box sets it). PDF keeps Files' PDF icon.
 * D1614: plain text keeps the lines-on-a-page icon; a word-processor document is the page with a pen.
 */
export const FILE_KIND_ICONS: Record<FileKind, LucideIcon> = {
  pdf: FileType, document: FilePenLine, text: FileText, spreadsheet: FileSpreadsheet, presentation: Presentation, archive: FileArchive,
  audio: FileAudio, video: FileVideo, code: FileCode, image: FileImage, other: File
};

/** A kind this build does not know draws the generic file and is read as "File". */
const known = (kind: string): kind is FileKind => Object.hasOwn(FILE_KIND_ICONS, kind);

/**
 * A file's kind icon, named for screen readers ("PDF", "Spreadsheet"… "File") so the row reads kind then
 * name once (the name is the row's own text). It is the bare svg: it takes the box the caller's wrapper
 * gives it, exactly as the generic icon did. A label only (T814).
 */
export function FileKindIcon({ kind }: { kind: FileKind | string }) {
  const sure = known(kind) ? kind : "other";
  const Icon = FILE_KIND_ICONS[sure];
  return <Icon role="img" aria-label={FILE_KIND_LABELS[sure]} focusable="false" data-file-kind={sure} />;
}
