import type moment from "moment";
import { Notice, Plugin } from "obsidian";
import {
  createDailyNote,
  getDailyNote,
  getAllDailyNotes,
} from "obsidian-daily-notes-interface";

import { ConfirmationModal } from "./modal";
import { LogbookRenderer } from "./renderer";
import {
  DEFAULT_SETTINGS,
  ISettings,
  OmniFocusLogbookSettingsTab,
} from "./settings";

import {
  getTasksFromOmniFocusLogbook,
  ITask,
} from "./omnifocus";
import { groupBy, isMacOS, updateSection } from "./textUtils";

declare global {
  interface Window {
    moment: typeof moment;
  }
}

export default class OmniFocusLogbookPlugin extends Plugin {
  public options: ISettings;
  private syncTimeoutId: number;
  private settingsTab: OmniFocusLogbookSettingsTab;
  private isSyncing = false;
  private isUnloaded = false;

  async onload(): Promise<void> {
    if (!isMacOS()) {
      console.info(
        "Failed to load OmniFocus Logbook plugin. Platform not supported"
      );
      return;
    }

    this.scheduleNextSync = this.scheduleNextSync.bind(this);
    this.syncLogbook = this.syncLogbook.bind(this);
    this.tryToScheduleSync = this.tryToScheduleSync.bind(this);
    this.tryToSyncLogbook = this.tryToSyncLogbook.bind(this);

    this.addCommand({
      id: "sync-omnifocus-logbook",
      name: "Sync",
      callback: () => setTimeout(this.tryToSyncLogbook, 20),
    });
    this.addCommand({
      id: "sync-omnifocus-logbook-today",
      name: "Sync today only",
      callback: () => this.tryToSyncToday(),
    });

    await this.loadOptions();

    this.settingsTab = new OmniFocusLogbookSettingsTab(this.app, this);
    this.addSettingTab(this.settingsTab);

    if (this.options.hasAcceptedDisclaimer && this.options.isSyncEnabled) {
      if (this.app.workspace.layoutReady) {
        this.scheduleNextSync();
      } else {
        this.registerEvent(
          this.app.workspace.on("layout-ready", this.scheduleNextSync)
        );
      }
    }
  }

  async tryToSyncLogbook(): Promise<void> {
    if (this.options.hasAcceptedDisclaimer) {
      await this.syncLogbook();
    } else {
      new ConfirmationModal(this.app, {
        cta: "Sync",
        onAccept: async () => {
          await this.writeOptions({ hasAcceptedDisclaimer: true });
          await this.syncLogbook();
        },
        text:
          "Enabling sync will backfill your OmniFocus completed and dropped task history into Obsidian. Existing historical entries are retained, but matching OmniFocus task entries, including their notes, are updated. This may create or modify hundreds of notes. Back up your vault and test in a test vault before continuing.",
        title: "Sync Now?",
      }).open();
    }
  }

  async tryToScheduleSync(): Promise<void> {
    if (this.options.hasAcceptedDisclaimer) {
      this.scheduleNextSync();
    } else {
      new ConfirmationModal(this.app, {
        cta: "Sync",
        onAccept: async () => {
          await this.writeOptions({ hasAcceptedDisclaimer: true });
          this.scheduleNextSync();
        },
        onCancel: async () => {
          await this.writeOptions({ isSyncEnabled: false });
          // update the settings tab display
          this.settingsTab.display();
        },
        text:
          "Enabling sync will backfill your OmniFocus completed and dropped task history into Obsidian. Existing historical entries are retained, but matching OmniFocus task entries, including their notes, are updated. This may create or modify hundreds of notes. Back up your vault and test in a test vault before continuing.",
        title: "Sync Now?",
      }).open();
    }
  }

  tryToSyncToday(): void {
    new ConfirmationModal(this.app, {
      cta: "Sync today only",
      onAccept: async () => {
        await this.syncLogbook(true);
      },
      text:
        "This updates only today's daily note using actions completed or dropped today, including their child actions and notes. Matching imported task blocks are refreshed. Other days are not modified. This does not accept the full-history disclaimer, advance normal sync history, or enable periodic syncing.",
      title: "Sync Today's Tasks?",
    }).open();
  }

  async syncLogbook(todayOnly = false): Promise<void> {
    if (this.isUnloaded || this.isSyncing || !todayOnly && !this.options.hasAcceptedDisclaimer) return;
    this.isSyncing = true;
    this.cancelScheduledSync();
    const syncStartedAt = window.moment().unix();
    try {
      const logbookRenderer = new LogbookRenderer(this.app, this.options);
      const dailyNotes = getAllDailyNotes();
      const latestSyncTime = todayOnly ? syncStartedAt : this.options.latestSyncTime || 0;

      const exported = await getTasksFromOmniFocusLogbook(latestSyncTime, this.options.doesSyncNoteBody, todayOnly);
      if (this.isUnloaded) return;
      const tasks = todayOnly ? exported.filter(task =>
        window.moment.unix(task.stopDate).isSame(window.moment.unix(syncStartedAt), "day")
      ) : exported;

      const daysToTasks: Record<string, ITask[]> = groupBy(
        tasks,
        (task) => window.moment.unix(task.stopDate).startOf("day").format()
      );

      for (const [dateStr, tasks] of Object.entries(daysToTasks)) {
        if (this.isUnloaded) return;
        const date = window.moment(dateStr);

        let dailyNote = getDailyNote(date, dailyNotes);
        if (!dailyNote) {
          dailyNote = await createDailyNote(date);
        }

        await updateSection(
          this.app,
          dailyNote,
          this.options.sectionHeading,
          logbookRenderer.render(tasks)
        );
      }

      if (!todayOnly) await this.writeOptions({ latestSyncTime: syncStartedAt });
      new Notice(todayOnly ?
        tasks.length ? "OmniFocus Logbook: today's sync complete" :
          "OmniFocus Logbook: no completed or dropped actions found for today" :
        "OmniFocus Logbook sync complete");
    } catch (err) {
      console.error("[OmniFocus Logbook] Sync failed", err);
      new Notice(`OmniFocus Logbook sync failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.isSyncing = false;
      this.scheduleNextSync(true);
    }
  }

  onunload(): void {
    this.isUnloaded = true;
    this.cancelScheduledSync();
  }

  cancelScheduledSync(): void {
    if (this.syncTimeoutId !== undefined) {
      window.clearTimeout(this.syncTimeoutId);
      this.syncTimeoutId = undefined;
    }
  }

  scheduleNextSync(afterAttempt = false): void {
    const now = window.moment().unix();

    this.cancelScheduledSync();
    if (this.isUnloaded || this.isSyncing || !this.options.hasAcceptedDisclaimer ||
        !this.options.isSyncEnabled || !Number.isFinite(this.options.syncInterval) ||
        this.options.syncInterval <= 0) {
      console.debug("[OmniFocus Logbook] scheduling skipped, no syncInterval set");
      return;
    }

    const { latestSyncTime, syncInterval } = this.options;
    const nextSync = afterAttempt ? syncInterval * 1000 :
      Math.max((latestSyncTime + syncInterval - now) * 1000, 20);

    console.debug(`[OmniFocus Logbook] next sync scheduled in ${nextSync}ms`);
    this.syncTimeoutId = window.setTimeout(this.syncLogbook, nextSync);
  }

  async loadOptions(): Promise<void> {
    const savedOptions = await this.loadData();
    this.options = Object.assign({}, DEFAULT_SETTINGS, savedOptions);
    if (savedOptions?.source !== "omnifocus") {
      this.options.source = "omnifocus";
      this.options.latestSyncTime = 0;
      this.options.hasAcceptedDisclaimer = false;
      this.options.isSyncEnabled = false;
      await this.saveData(this.options);
    }
    if (!this.options.hasAcceptedDisclaimer) {
      // In case the user quits before accepting sync modal,
      // this keep the settings in sync
      this.options.isSyncEnabled = false;
    }
  }

  async writeOptions(diff: Partial<ISettings>): Promise<void> {
    const options = Object.assign({}, this.options, diff);
    await this.saveData(options);
    this.options = options;

    // Sync toggled on/off
    if (diff.isSyncEnabled !== undefined) {
      if (diff.isSyncEnabled) {
        this.tryToScheduleSync();
      } else {
        this.cancelScheduledSync();
      }
    } else if (diff.syncInterval !== undefined && this.options.isSyncEnabled) {
      // reschedule if interval changed
      this.tryToScheduleSync();
    }
  }
}
