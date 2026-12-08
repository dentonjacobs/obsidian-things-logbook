export interface IRichNoteRun {
  text: string;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  link: string;
}

export function richNoteToMarkdown(runs: IRichNoteRun[]): string {
  const combined: IRichNoteRun[] = [];
  for (const run of runs) {
    const normalized = { ...run, text: run.text.replace(/\uFFFC/g, "").replace(/\r\n?/g, "\n") };
    const previous = combined[combined.length - 1];
    if (previous && previous.bold === run.bold && previous.italic === run.italic &&
        previous.strike === run.strike && previous.link === run.link) {
      previous.text += normalized.text;
    } else {
      combined.push(normalized);
    }
  }

  const fullText = combined.map(run => run.text).join("");
  const protectedRanges: { start: number; end: number }[] = [];
  // Scan the full note so Markdown syntax spanning attribute runs stays intact.
  const syntax = /(`{3,}|~{3,})[^\n]*\n[\s\S]*?\1|(`+)[^\n]*?\2|!?\[\[[^\n]*?\]\]|!?\[[^\]\n]*\]\((?:\\.|[^\\)\n]|\([^)\n]*\))*\)|(?<![A-Za-z0-9])(\*{1,3}|_{1,3}|~~)(?=\S)[^\n]*?\S\3(?![A-Za-z0-9])/g;
  let match: RegExpExecArray;
  while ((match = syntax.exec(fullText)) !== null) {
    protectedRanges.push({ start: match.index, end: match.index + match[0].length });
  }
  let inFence = false;
  const render = (run: IRichNoteRun): string => run.text
    .split("\n").map(line => {
      if (/^\s*(`{3,}|~{3,})/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      line = line.replace(/^([ \t]*)[\u2022\u25E6\u25AA]\s+/, "$1- ")
        .replace(/^([ \t]*\d+[.)])\t+/, "$1 ");
      const prefix = line.match(/^([ \t]*(?:[-+*]|\d+[.)]|#{1,6}|>)\s+)/)?.[0] || "";
      const rest = line.slice(prefix.length);
      const leading = rest.match(/^\s*/)[0];
      const trailing = rest.match(/\s*$/)[0];
      let body = rest.trim();
      if (!body) return line;
      // Existing code, wiki links and Markdown links must not be double-wrapped.
      const isCode = /^(`+)[\s\S]*\1$/.test(body);
      const isLink = /^\[.*\]\(.*\)$/.test(body) || /^\[\[.*\]\]$/.test(body);
      if (!isCode) {
        if (run.bold && !(body.startsWith("**") && body.endsWith("**"))) body = `**${body}**`;
        if (run.italic && !(body.startsWith("*") && body.endsWith("*") && !run.bold)) body = `*${body}*`;
        if (run.strike && !(body.startsWith("~~") && body.endsWith("~~"))) body = `~~${body}~~`;
        if (run.link && !isLink) {
          const url = run.link.replace(/[<>\s()]/g, char => {
            const encoded = encodeURIComponent(char);
            return encoded === char ? `%${char.charCodeAt(0).toString(16).toUpperCase()}` : encoded;
          });
          body = `[${body.replace(/[[\]]/g, "\\$&")}](${url})`;
        }
      }
      return `${prefix}${leading}${body}${trailing}`;
    }).join("\n");

  let offset = 0;
  return combined.map(run => {
    const end = offset + run.text.length;
    const parts: string[] = [];
    let position = offset;
    for (const range of protectedRanges) {
      if (range.end <= position || range.start >= end) continue;
      if (range.start > position) {
        parts.push(render({ ...run, text: fullText.slice(position, range.start) }));
        position = range.start;
      }
      const until = Math.min(end, range.end);
      parts.push(fullText.slice(position, until));
      position = until;
    }
    if (position < end) parts.push(render({ ...run, text: fullText.slice(position, end) }));
    offset = end;
    return parts.join("");
  }).join("").replace(/^\n+|\n+$/g, "");
}

// This JXA script reads style metadata from the supported macOS scripting API.
export const RICH_NOTE_EXPORT_SCRIPT = `
ObjC.import("Foundation");
const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const ids = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)));
const app = Application("OmniFocus");
const document = app.defaultDocument;
JSON.stringify(ids.map(id => {
  const note = document.flattenedTasks.byId(id).note;
  const runs = note.attributeRuns;
  const text = runs.text();
  return { uuid: id, runs: text.map((text, index) => {
    const attributes = runs[index].style.attributes;
    const names = attributes.name();
    const values = attributes.value();
    const value = name => {
      const position = names.indexOf(name);
      if (position < 0) throw new Error("Missing OmniFocus note attribute: " + name);
      return values[position];
    };
    return {
      text: text,
      bold: Number(value("font-weight")) >= 9,
      italic: !!Number(value("font-italic")),
      strike: String(value("strikethrough-style")) !== "none" && !!value("strikethrough-style"),
      link: String(value("link") || "")
    };
  })};
}));`;

export function parseRichNotes(output: string): Map<string, string> {
  const records: unknown = JSON.parse(output);
  if (!Array.isArray(records)) throw new Error("OmniFocus returned an invalid rich-note export");
  const notes = new Map<string, string>();
  for (const value of records) {
    if (!value || typeof value !== "object") throw new Error("Invalid OmniFocus note");
    const record = value as Record<string, unknown>;
    if (typeof record.uuid !== "string" || !Array.isArray(record.runs)) {
      throw new Error("Invalid OmniFocus note");
    }
    const runs: IRichNoteRun[] = [];
    for (const value of record.runs) {
      if (!value || typeof value !== "object") throw new Error("Invalid OmniFocus note style");
      const run = value as Record<string, unknown>;
      if (typeof run.text !== "string" || typeof run.link !== "string" ||
          typeof run.bold !== "boolean" || typeof run.italic !== "boolean" ||
          typeof run.strike !== "boolean") throw new Error("Invalid OmniFocus note style");
      runs.push({ text: run.text, link: run.link, bold: run.bold, italic: run.italic, strike: run.strike });
    }
    notes.set(record.uuid, richNoteToMarkdown(runs));
  }
  return notes;
}
