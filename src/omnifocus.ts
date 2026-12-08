import { execFile } from "child_process";
import { parseRichNotes, RICH_NOTE_EXPORT_SCRIPT } from "./notes";

export interface ISubTask {
  uuid: string;
  notes: string;
  completed: boolean;
  cancelled: boolean;
  title: string;
  subtasks: ISubTask[];
}

export interface ITask {
  uuid: string;
  title: string;
  notes: string;
  area: string;
  project: string;
  tags: string[];
  stopDate: number;
  modifiedDate?: number;
  cancelled: boolean;
  parentId: string;
  subtasks: ISubTask[];
}

// Runs inside OmniFocus, not in the JXA process. No database paths or writes.
export const OMNIFOCUS_EXPORT_SCRIPT = `(() => {
  function seconds(date) {
    return date ? date.getTime() / 1000 : 0;
  }
  function child(task) {
    return {
      uuid: task.id.primaryKey,
      notes: task.note,
      title: task.name.trimEnd(),
      completed: !!task.effectiveCompletedDate,
      cancelled: !!task.effectiveDropDate && !task.effectiveCompletedDate,
      subtasks: task.children.map(child)
    };
  }
  function modified(task) {
    return task.children.reduce((date, child) => Math.max(date, modified(child)), seconds(task.modified));
  }
  return JSON.stringify(flattenedTasks.filter(task =>
    !task.project && (task.effectiveCompletedDate || task.effectiveDropDate)
  ).map(task => {
    const project = task.containingProject;
    const parent = task.parent;
    const completion = task.effectiveCompletedDate;
    return {
      uuid: task.id.primaryKey,
      title: task.name.trimEnd(),
      notes: task.note,
      area: project && project.parentFolder ? project.parentFolder.name : "",
      project: project ? project.name : "",
      tags: task.tags.map(tag => tag.name),
      stopDate: seconds(completion || task.effectiveDropDate),
      modifiedDate: modified(task),
      cancelled: !completion,
      parentId: parent && !parent.project ? parent.id.primaryKey : "",
      subtasks: task.children.map(child)
    };
  }));
})()`;

function isSubTask(value: unknown): value is ISubTask {
  if (!value || typeof value !== "object") return false;
  const task = value as Record<string, unknown>;
  return typeof task.title === "string" &&
    typeof task.uuid === "string" && typeof task.notes === "string" &&
    typeof task.completed === "boolean" &&
    typeof task.cancelled === "boolean" &&
    Array.isArray(task.subtasks) && task.subtasks.every(isSubTask);
}

function isTask(value: unknown): value is ITask {
  if (!value || typeof value !== "object") return false;
  const task = value as Record<string, unknown>;
  return ["uuid", "title", "notes", "area", "project", "parentId"]
    .every(key => typeof task[key] === "string") &&
    typeof task.stopDate === "number" && Number.isFinite(task.stopDate) &&
    (task.modifiedDate === undefined || typeof task.modifiedDate === "number" && Number.isFinite(task.modifiedDate)) &&
    task.stopDate > 0 && typeof task.cancelled === "boolean" &&
    Array.isArray(task.tags) && task.tags.every(tag => typeof tag === "string") &&
    Array.isArray(task.subtasks) && task.subtasks.every(isSubTask);
}

export function parseOmniFocusTasks(output: string): ITask[] {
  const tasks: unknown = JSON.parse(output);
  if (!Array.isArray(tasks) || !tasks.every(isTask)) {
    throw new Error("OmniFocus returned an invalid task export");
  }
  return tasks.sort((a, b) => a.stopDate - b.stopDate);
}

export function selectTasksForSync(tasks: ITask[], latestSyncTime: number, syncDayOnly = false): ITask[] {
  const start = new Date(latestSyncTime * 1000);
  start.setHours(0, 0, 0, 0);
  const affectedDays = new Set(tasks.filter(task =>
    syncDayOnly ? new Date(task.stopDate * 1000).toDateString() === start.toDateString() :
      latestSyncTime === 0 || task.stopDate >= start.getTime() / 1000 ||
      task.modifiedDate >= latestSyncTime
  ).map(task => new Date(task.stopDate * 1000).toDateString()));
  const selected = tasks.filter(task => affectedDays.has(new Date(task.stopDate * 1000).toDateString()));
  const byId = new Map(tasks.map(task => [task.uuid, task]));
  return selected.filter(task => {
    let parent = byId.get(task.parentId);
    while (parent) {
      // Children completed on a different day still get their own daily entry.
      if (new Date(parent.stopDate * 1000).toDateString() ===
          new Date(task.stopDate * 1000).toDateString()) return false;
      parent = byId.get(parent.parentId);
    }
    return true;
  });
}

async function runScript(script: string, input?: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const process = execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], {
      encoding: "utf8",
      timeout: 120000,
      maxBuffer: 64 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`OmniFocus automation failed: ${stderr.trim() || error.message}`));
      } else {
        resolve(stdout);
      }
    });
    if (input !== undefined) {
      process.stdin.on("error", reject);
      process.stdin.end(input);
    }
  });
}

export async function getTasksFromOmniFocusLogbook(latestSyncTime: number, includeNotes = true, syncDayOnly = false): Promise<ITask[]> {
  const script = `Application("OmniFocus").evaluateJavascript(${JSON.stringify(OMNIFOCUS_EXPORT_SCRIPT)})`;
  const tasks = selectTasksForSync(parseOmniFocusTasks(await runScript(script)), latestSyncTime, syncDayOnly);
  if (!includeNotes) return tasks;
  const ids = new Set<string>();
  const collect = (task: ITask | ISubTask): void => {
    if (task.notes) ids.add(task.uuid);
    task.subtasks.forEach(collect);
  };
  tasks.forEach(collect);
  if (ids.size) {
    const notes = new Map<string, string>();
    const identifiers = [...ids];
    for (let offset = 0; offset < identifiers.length; offset += 100) {
      const batch = identifiers.slice(offset, offset + 100);
      const exported = parseRichNotes(await runScript(RICH_NOTE_EXPORT_SCRIPT, JSON.stringify(batch)));
      for (const uuid of batch) {
        if (!exported.has(uuid)) throw new Error(`OmniFocus did not export the note for ${uuid}`);
        notes.set(uuid, exported.get(uuid));
      }
    }
    const apply = (task: ITask | ISubTask): void => {
      if (notes.has(task.uuid)) task.notes = notes.get(task.uuid);
      task.subtasks.forEach(apply);
    };
    tasks.forEach(apply);
  }
  return tasks;
}
