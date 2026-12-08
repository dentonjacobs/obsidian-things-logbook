import { App } from "obsidian";
import { ISettings } from "./settings";
import { ISubTask, ITask } from "./omnifocus";
import { getHeadingLevel, getTab, groupBy, toHeading } from "./textUtils";

export class LogbookRenderer {
  private app: App;
  private settings: ISettings;

  constructor(app: App, settings: ISettings) {
    this.app = app;
    this.settings = settings;
    this.renderTask = this.renderTask.bind(this);
  }

  renderTask(task: ITask): string {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vault = this.app.vault as any;
    const tab = getTab(vault.getConfig("useTab"), vault.getConfig("tabSize"));
    const prefix = this.settings.tagPrefix;

    const tags = task.tags
      .filter((tag) => !!tag)
      .map((tag) => tag.replace(/\s+/g, "-").toLowerCase())
      .map((tag) => `#${prefix}${tag}`)
      .join(" ");

    const taskTitle = `[${task.title}](omnifocus:///task/${encodeURIComponent(task.uuid)}) ${tags}`.trimEnd()

    const renderNotes = (notes: string, depth: number): string[] =>
      this.settings.doesSyncNoteBody && notes
        ? notes.trimEnd().split("\n").map(line => line ? `${tab.repeat(depth)}${line}` : "")
        : [];

    const renderSubtask = (subtask: ISubTask, depth: number): string[] => [
      `${tab.repeat(depth)}- [${subtask.cancelled ? this.settings.canceledMark : subtask.completed ? "x" : " "}] [${subtask.title}](omnifocus:///task/${encodeURIComponent(subtask.uuid)})`,
      ...renderNotes(subtask.notes, depth + 1),
      ...subtask.subtasks.flatMap(child => renderSubtask(child, depth + 1)),
    ];

    return [
      `- [${task.cancelled ? this.settings.canceledMark : 'x'}] ${taskTitle}`,
      ...renderNotes(task.notes, 1),
      ...task.subtasks.flatMap(subtask => renderSubtask(subtask, 1)),
    ]
      .join("\n");
  }

  public render(tasks: ITask[]): string {
    const { sectionHeading, doesSyncProject, doesAddNewlineBeforeHeadings } = this.settings;
    const headings = groupBy<ITask>(tasks, (task) => (doesSyncProject ? task.project : "") || task.area || "");
    const headingLevel = getHeadingLevel(sectionHeading);

    const output = [sectionHeading];
    Object.entries(headings).map(([heading, tasks]) => {
      if (heading !== "") {
        output.push(toHeading(heading, headingLevel + 1, doesAddNewlineBeforeHeadings));
      }
      output.push(...tasks.map(this.renderTask));
    });

    return output.join("\n");
  }
}
