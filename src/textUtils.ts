import type { App, TFile } from "obsidian";
import { getEditorForFile } from "./fileUtils";
import { mergeLogbookContent } from "./logbook";

export function getHeadingLevel(line = ""): number | null {
  const heading = line.match(/^(#{1,6})\s+\S/);
  return heading ? heading[1].length : null;
}

export function toHeading(title: string, level: number, addEmptyLine: boolean): string {
  const emptyLine = addEmptyLine ? "\n" : "";
  const hash = "".padStart(level, "#");
  return `${emptyLine}${hash} ${title}`;
}

export function getTab(useTab: boolean, tabSize: number): string {
  if (useTab) {
    return "\t";
  }
  return "".padStart(tabSize, " ");
}

export function groupBy<T>(
  arr: T[],
  predicate: (item: T) => string | number
): Record<string | number, T[]> {
  return arr.reduce((acc, elem) => {
    const val = predicate(elem);
    acc[val] = acc[val] || [];
    acc[val].push(elem);
    return acc;
  }, Object.create(null) as Record<string | number, T[]>);
}

export function isMacOS(): boolean {
  return navigator.appVersion.indexOf("Mac") !== -1;
}

export async function updateSection(
  app: App,
  file: TFile,
  heading: string,
  sectionContents: string
): Promise<void> {
  const headingLevel = getHeadingLevel(heading);
  if (!headingLevel) {
    throw new Error("The logbook section heading must be a Markdown heading");
  }

  const { vault } = app;
  const editor = getEditorForFile(app, file);
  const fileContents = editor ? editor.getValue() : await vault.read(file);
  const fileLines = fileContents.split("\n");

  let logbookSectionLineNum = -1;
  let nextSectionLineNum = -1;
  let fence = "";

  for (let i = 0; i < fileLines.length; i++) {
    const fenceMatch = fileLines[i].match(/^[ \t]*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length &&
          fileLines[i].slice(fenceMatch[0].length).trim() === "") fence = "";
      continue;
    }
    if (fence) continue;
    if (fileLines[i] === heading) {
      logbookSectionLineNum = i;
    } else if (logbookSectionLineNum !== -1) {
      const currLevel = /^\S/.test(fileLines[i]) ? getHeadingLevel(fileLines[i]) : null;
      if (currLevel && currLevel <= headingLevel) {
        nextSectionLineNum = i;
        break;
      }
    }
  }

  const mergedContent = mergeLogbookContent(
    logbookSectionLineNum !== -1
      ? fileLines.slice(logbookSectionLineNum + 1, nextSectionLineNum !== -1 ? nextSectionLineNum : fileLines.length).join("\n")
      : "",
    sectionContents,
    heading
  );

  if (editor) {
    // if the "## Logbook" header exists, we just replace the
    // section. If it doesn't, we need to append it to the end
    // if the file and add `\n` for separation.
    if (logbookSectionLineNum !== -1) {
      const from = { line: logbookSectionLineNum, ch: 0 };
      const to =
        nextSectionLineNum !== -1
          ? { line: nextSectionLineNum, ch: 0 }
          : { line: fileLines.length - 1, ch: fileLines[fileLines.length - 1].length };
      editor.replaceRange(`${mergedContent}\n`, from, to);
      return;
    } else {
      const pos = { line: fileLines.length - 1, ch: fileLines[fileLines.length - 1].length };
      editor.replaceRange(`\n\n${mergedContent}`, pos, pos);
      return;
    }
  }

  // Editor is not open, modify the file on disk...
  if (logbookSectionLineNum !== -1) {
    // Section already exists, just replace
    const prefix = fileLines.slice(0, logbookSectionLineNum);
    const suffix =
      nextSectionLineNum !== -1 ? fileLines.slice(nextSectionLineNum) : [];

    return vault.modify(
      file,
      [...prefix, mergedContent, ...suffix].join("\n")
    );
  } else {
    // Section does not exist, append to end of file.
    return vault.modify(file, [...fileLines, "", mergedContent].join("\n"));
  }
}
