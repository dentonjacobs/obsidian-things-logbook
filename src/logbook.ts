interface IChunk {
  uuid?: string;
  lines: string[];
}

interface IGroup {
  heading: string;
  chunks: IChunk[];
}

function parseGroups(content: string, heading: string): IGroup[] {
  const groupLevel = heading.match(/^#+/)[0].length + 1;
  const groups: IGroup[] = [{ heading: "", chunks: [] }];
  let group = groups[0];
  let chunk: IChunk;
  let fence = "";
  for (const line of content.split("\n")) {
    if (line === heading && !fence) continue;
    const fenceMatch = line.match(/^(`{3,}|~{3,})/);
    const insideFence = !!fence;
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length &&
          line.slice(fenceMatch[0].length).trim() === "") fence = "";
    }
    const headingMatch = !insideFence && !fenceMatch && line.match(/^(#+)\s+\S/);
    if (headingMatch && headingMatch[1].length === groupLevel) {
      group = { heading: line.trimEnd(), chunks: [] };
      groups.push(group);
      chunk = undefined;
      continue;
    }
    const taskLine = !insideFence && !fenceMatch && /^- \[[^\]]*\] /.test(line);
    const uuid = taskLine && line.match(/\(omnifocus:\/\/\/task\/([^)\s]+)\)/)?.[1];
    if (uuid || !chunk || chunk.uuid && /^\S/.test(line) && !insideFence) {
      chunk = { uuid: uuid || undefined, lines: [] };
      group.chunks.push(chunk);
    }
    chunk.lines.push(line);
  }
  return groups;
}

export function mergeLogbookContent(existing: string, incoming: string, heading: string): string {
  const existingGroups = parseGroups(existing, heading);
  const incomingGroups = parseGroups(incoming, heading);
  const updates = new Map<string, { heading: string; chunk: IChunk }>();
  const nestedIds = new Set<string>();
  for (const group of incomingGroups) {
    for (const chunk of group.chunks) {
      if (chunk.uuid) {
        updates.set(chunk.uuid, { heading: group.heading, chunk });
        for (const line of chunk.lines) {
          const id = /^[ \t]+- \[[^\]]*\] /.test(line) &&
            line.match(/\(omnifocus:\/\/\/task\/([^)\s]+)\)/)?.[1];
          if (id) nestedIds.add(id);
        }
      }
    }
  }
  const groups = new Map<string, IGroup>();
  const getGroup = (heading: string): IGroup => {
    if (!groups.has(heading)) groups.set(heading, { heading, chunks: [] });
    return groups.get(heading);
  };
  const seen = new Set<string>();
  for (const group of existingGroups) {
    getGroup(group.heading);
    for (const chunk of group.chunks) {
      if (!chunk.uuid) {
        getGroup(group.heading).chunks.push(chunk);
      } else if (!seen.has(chunk.uuid)) {
        if (nestedIds.has(chunk.uuid) && !updates.has(chunk.uuid)) {
          seen.add(chunk.uuid);
          continue;
        }
        const update = updates.get(chunk.uuid);
        getGroup(update ? update.heading : group.heading).chunks.push(update ? update.chunk : chunk);
        seen.add(chunk.uuid);
      }
    }
  }
  for (const [uuid, update] of updates) {
    if (!seen.has(uuid)) getGroup(update.heading).chunks.push(update.chunk);
  }

  const groupLevel = heading.match(/^#+/)[0].length + 1;
  const spaceHeadings = incoming.split("\n").some((line, i, lines) =>
    i > 0 && !lines[i - 1].trim() && line.startsWith(`${"#".repeat(groupLevel)} `)
  );
  const output = [heading];
  for (const group of groups.values()) {
    const chunks = group.chunks.map(chunk => chunk.lines.join("\n").trimEnd()).filter(Boolean);
    if (!chunks.length) continue;
    if (group.heading) {
      if (spaceHeadings) output.push("");
      output.push(group.heading);
    }
    output.push(...chunks);
  }
  return output.join("\n");
}
