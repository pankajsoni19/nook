import { CircleAlert, FileImage, RotateCcw, X } from "lucide-react";
import { fileKindOf } from "../../shared/fileKinds";
import { formatBytes } from "../files/filesApi";
import { FileKindIcon } from "../ui/FileKindIcon";
import type { AttachQueue, ChipHelpers } from "./ComposerFiles";

/**
 * MSG-F (the chunk budget, D1594): parts of the composer needed only once something happens in it,
 * loaded outside the Messages chunk and fetched as soon as a composer is on screen: the file chips
 * (after a file is attached, pasted or dropped). Like AgentParts, it imports nothing of the Messages
 * chunk (the composer hands it the attach model's helpers), so the bundler keeps that chunk whole.
 */

/**
 * MSG-F review (M4, D1604): where focus goes once a chip's × removed it (never the page): the next
 * chip's × (the one before when it was the last) when it was removed from the keyboard and chips remain,
 * else the message box the chips belong to.
 */
function removeChip(button: HTMLElement, keyboard: boolean) {
  const list = button.closest("ul");
  const box = button.closest(".msg-composer-box")?.querySelector<HTMLElement>(".msg-composer-input");
  const removes = list ? [...list.querySelectorAll<HTMLElement>("button[aria-label^='Remove']")] : [];
  const at = removes.indexOf(button);
  window.setTimeout(() => {
    const left = list?.isConnected ? removes.filter((item) => item !== button && item.isConnected) : [];
    const next = keyboard ? left[Math.min(at, left.length - 1)] : undefined;
    (next ?? box)?.focus({ preventScroll: true });
  }, 0);
}

/** The pending files as chips above the textarea: thumbnail or icon, name, size or progress, Retry, remove (keyboard reachable). */
export function FileChips({ files, helpers }: { files: AttachQueue; helpers: ChipHelpers }) {
  const { isImageMime, nameParts, withoutPeriod } = helpers;
  // A failed upload's reason in full under the chips (the chip itself is narrow on a phone).
  const failed = files.queue.find((item) => item.status === "failed");
  return <div className="msg-chips-wrap">
    {files.queue.length > 0 && <ul className="msg-chips" aria-label="Files to send">
      {files.queue.map((item) => {
        const image = isImageMime(item.mime);
        const { stem, ext } = nameParts(item.name);
        const percent = Math.round(item.progress * 100);
        return <li key={item.key} className={`msg-chip msg-chip-${item.status}`}>
          {/* MSG-H (D1611): an image keeps its thumbnail (or the image icon), hidden as today; any other file shows its kind's named icon. */}
          {image || item.previewUrl ? <span className="msg-chip-thumb" aria-hidden="true">{item.previewUrl ? <img src={item.previewUrl} alt="" draggable={false} /> : <FileImage />}</span>
            : <span className="msg-chip-thumb"><FileKindIcon kind={fileKindOf(item.mime, item.name)} /></span>}
          <span className="msg-chip-text">
            <span className="msg-chip-name" title={item.name}><span className="msg-file-stem">{stem}</span>{ext && <span className="msg-file-ext">{ext}</span>}</span>
            <span className="msg-chip-meta" role={item.status === "failed" ? "alert" : undefined}>
              {item.status === "waiting" ? <span>Waiting…</span>
                : item.status === "uploading" ? <><span className="msg-chip-bar" aria-hidden="true"><span style={{ width: `${percent}%` }} /></span><span>{percent}%</span></>
                : item.status === "failed" ? <><CircleAlert aria-hidden="true" /><span title={item.error ?? undefined}>Not uploaded</span></>
                  : <span>{formatBytes(item.size)}</span>}
            </span>
          </span>
          {item.status === "failed" && !item.final && <button type="button" className="msg-chip-button" aria-label={`Retry ${item.name}`} title="Retry" onClick={() => files.retry(item.key)}><RotateCcw /></button>}
          <button type="button" className="msg-chip-button" aria-label={`Remove ${item.name}`} title="Remove" onClick={(event) => { removeChip(event.currentTarget, event.detail === 0); files.remove(item.key); }}><X /></button>
        </li>;
      })}
    </ul>}
    {!files.notice && failed && <p className="msg-chips-notice msg-chips-failed" role="alert"><CircleAlert aria-hidden="true" /><span>{failed.name} did not upload: {withoutPeriod(failed.error ?? "Upload failed")}. {failed.final ? "Remove it to send the rest." : "Retry it or remove it."}</span></p>}
    {files.notice && <p className="msg-chips-notice" role="status"><CircleAlert aria-hidden="true" /><span>{files.notice}</span>
      <button type="button" className="msg-chip-button msg-notice-close" aria-label="Dismiss" onClick={() => files.setNotice(null)}><X /></button></p>}
  </div>;
}
