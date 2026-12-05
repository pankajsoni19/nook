import { memo } from "react";
import type { MessageBlock } from "../../shared/messageBlocks";
import { Markdown, type RenderContext } from "../chat/markdown/render";

/**
 * `nook.blocks/v1` cards (docs/plan/MESSAGES.md §5.5, D1504, T764): each block type is a fixed React
 * component, so every string a key or an integration sent is React text (or Markdown through Chat's
 * renderer, which builds elements from tokens and keeps links to http(s), mailto, and Nook paths).
 * Nothing is fetched and no HTML string is ever produced. The card reuses the Markdown styles for its
 * code blocks and tables (`.chat-md-pre`, `.chat-md-table`) so they scroll inside the card.
 */

const cellText = (value: string | number | boolean | null) => value === null ? "" : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);

function Block({ block, context }: { block: MessageBlock; context: RenderContext }) {
  switch (block.type) {
    case "header":
      return <p className="msg-card-header">{block.text}</p>;
    case "section":
      return <div className="msg-card-section">
        {block.text && <Markdown text={block.text} context={context} />}
        {block.fields && <dl className="msg-card-fields">
          {block.fields.map((field, index) => <div key={index} className="msg-card-field"><dt>{field.label}</dt><dd>{field.value || "—"}</dd></div>)}
        </dl>}
      </div>;
    case "divider":
      return <hr className="msg-card-divider" />;
    case "context":
      return <p className="msg-card-context">{block.elements.map((element, index) => <span key={index}>{element}</span>)}</p>;
    case "table":
      return <div className="chat-md-table msg-card-table" tabIndex={0} role="region" aria-label="Table">
        <table>
          <thead><tr>{block.columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cellText(cell)}</td>)}</tr>)}</tbody>
        </table>
      </div>;
    case "code":
      return <div className="chat-md-pre msg-card-code">
        {block.language && <div className="chat-md-pre-bar"><span>{block.language}</span></div>}
        <pre tabIndex={0}><code>{block.text}</code></pre>
      </div>;
    case "list": {
      const items = block.items.map((item, index) => <li key={index}>{item}</li>);
      return block.style === "number" ? <ol className="msg-card-list">{items}</ol> : <ul className="msg-card-list">{items}</ul>;
    }
    case "status":
      return <p className="msg-card-status-row"><span className={`msg-card-status msg-tone-${block.tone}`}><span className="msg-card-status-dot" aria-hidden="true" />{block.label}</span></p>;
    default:
      // An unknown block (a newer schema version): nothing, the message's text is the fallback.
      return null;
  }
}

/** The card: the blocks in order, at most 680 px wide. */
export const BlockCard = memo(function BlockCard({ blocks, context }: { blocks: readonly MessageBlock[]; context: RenderContext }) {
  return <div className="msg-card chat-md">
    {blocks.map((block, index) => <Block key={index} block={block} context={context} />)}
  </div>;
});
