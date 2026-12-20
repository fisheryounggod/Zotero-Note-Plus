import { describe, expect, it } from "vitest";
import {
  ensureLogTag,
  formatLogEntryForObsidian,
  formatLogEntryForZoteroNoteHtml,
  getCompactDateSiblingPath,
  LOG_DEFAULT_COLOR,
  LOG_DEFAULT_TAG,
  logEntryToSummaryRecord,
  resolveObsidianLogPath,
  SummaryLogEntry,
} from "../src/core/summary-logs";

const SAMPLE_ENTRY: SummaryLogEntry = {
  id: "log-1764255600000-abc",
  text: "今日精读了 **地缘政治风险与跨境资本流动**，重点记录识别策略。",
  comment: "",
  tags: ["Log", "阅读记录"],
  color: LOG_DEFAULT_COLOR,
  createdAt: new Date(2026, 10, 27, 23, 15, 0).getTime(),
  updatedAt: new Date(2026, 10, 27, 23, 15, 0).getTime(),
  zoteroNoteID: 501,
  zoteroNoteKey: "NOTE501",
  obsidianPath: "/Users/mac/Vault/Log.md",
};

describe("summary-logs", () => {
  it("always includes #Log tag at the front without case-insensitive duplicates", () => {
    expect(ensureLogTag("")).toEqual([LOG_DEFAULT_TAG]);
    expect(ensureLogTag("log, 宏观, #想法")).toEqual(["Log", "宏观", "想法"]);
    expect(ensureLogTag(["Log", "实证", "LOG"])).toEqual(["Log", "实证"]);
  });

  it("resolves fixed, relative, empty, and date-templated Obsidian log paths", () => {
    const fixedDate = new Date(2026, 10, 27, 23, 15, 0);
    expect(resolveObsidianLogPath("", "/Users/mac/Vault", fixedDate)).toBe("/Users/mac/Vault/Log.md");
    expect(resolveObsidianLogPath("/Users/mac/Vault/Daily/{{date}}", "/Users/mac/Md", fixedDate)).toBe(
      "/Users/mac/Vault/Daily/2026-11-27.md",
    );
    expect(resolveObsidianLogPath("Logs/{{year}}/{{month}}/{{date}}.md", "/Users/mac/Vault", fixedDate)).toBe(
      "/Users/mac/Vault/Logs/2026/11/2026-11-27.md",
    );
    expect(resolveObsidianLogPath("/Users/mac/Vault/raw/logs/{{YYYYMMDD}}.md", "/Users/mac/Md", fixedDate)).toBe(
      "/Users/mac/Vault/raw/logs/20261127.md",
    );
    expect(resolveObsidianLogPath("raw/logs/{{dateCompact}}", "/Users/mac/Vault", fixedDate)).toBe(
      "/Users/mac/Vault/raw/logs/20261127.md",
    );
    expect(getCompactDateSiblingPath("/Users/mac/Vault/raw/logs/2026-11-27.md", fixedDate)).toBe(
      "/Users/mac/Vault/raw/logs/20261127.md",
    );
  });

  it("inserts cleanly into an existing Obsidian daily note's `## 日志` section in `- HH:mm #zotero-log` format", () => {
    const existingDaily = [
      "---",
      "tags: diary",
      "---",
      "",
      "## 阅读",
      "- 20:48 阅读记录",
      "",
      "## 日志",
      "",
      "## 昨日未完成",
      "- [ ] 复习计量",
      "",
    ].join("\n");

    const plainEntry: SummaryLogEntry = {
      ...SAMPLE_ENTRY,
      tags: ["Log"],
      text: "完成日志同步测试",
    };
    const updated1 = formatLogEntryForObsidian(plainEntry, existingDaily);
    expect(updated1).toContain("## 日志\n- 23:15 #zotero-log 完成日志同步测试\n\n## 昨日未完成");
    expect(updated1).not.toContain("## 2026-11-27");

    const secondEntry: SummaryLogEntry = {
      ...SAMPLE_ENTRY,
      id: "log-second",
      tags: ["Log", "阅读记录"],
      text: "第一行想法\n第二行细节",
      createdAt: new Date(2026, 10, 27, 23, 40, 0).getTime(),
    };
    const updated2 = formatLogEntryForObsidian(secondEntry, updated1);
    expect(updated2).toContain(
      "## 日志\n- 23:15 #zotero-log 完成日志同步测试\n- 23:40 #zotero-log #阅读记录 第一行想法\n  第二行细节\n\n## 昨日未完成",
    );
  });

  it("formats Obsidian log files with H2 date grouping and avoids duplicate same-day H2 headings", () => {
    const fresh = formatLogEntryForObsidian(SAMPLE_ENTRY, "");
    expect(fresh).toContain("# Notes-Plus 日志");
    expect(fresh).toContain("## 2026-11-27");
    expect(fresh).toContain("- 23:15 #zotero-log #阅读记录 今日精读了 **地缘政治风险与跨境资本流动**，重点记录识别策略。");

    const secondSameDay: SummaryLogEntry = {
      ...SAMPLE_ENTRY,
      id: "log-2",
      tags: ["Log"],
      text: "补充一条稳健性检验想法",
      createdAt: new Date(2026, 10, 27, 23, 40, 0).getTime(),
    };
    const appendedSameDay = formatLogEntryForObsidian(secondSameDay, fresh);
    // Should still only have ONE `## 2026-11-27` heading
    expect(appendedSameDay.match(/^## 2026-11-27$/gm)?.length).toBe(1);
    expect(appendedSameDay).toContain("- 23:40 #zotero-log 补充一条稳健性检验想法");

    const nextDay: SummaryLogEntry = {
      ...SAMPLE_ENTRY,
      id: "log-3",
      tags: ["Log"],
      text: "次日早晨计划",
      createdAt: new Date(2026, 10, 28, 9, 5, 0).getTime(),
    };
    const appendedNextDay = formatLogEntryForObsidian(nextDay, appendedSameDay);
    expect(appendedNextDay).toContain("## 2026-11-28\n- 09:05 #zotero-log 次日早晨计划");
  });

  it("formats Zotero log note HTML and maps log entry into a full SummaryRecord", () => {
    const html = formatLogEntryForZoteroNoteHtml(SAMPLE_ENTRY);
    expect(html).toContain("<hr/>");
    expect(html).toContain("2026-11-27 23:15");
    expect(html).toContain("#Log #阅读记录");
    expect(html).toContain("<strong>地缘政治风险与跨境资本流动</strong>");

    const rec = logEntryToSummaryRecord(SAMPLE_ENTRY, 1);
    expect(rec.uid).toBe("log:log-1764255600000-abc");
    expect(rec.annotationType).toBe("log");
    expect(rec.tags).toEqual(["Log", "阅读记录"]);
    expect(rec.parentTitle).toBe("日志");
    expect(rec.obsidianLogPath).toBe("/Users/mac/Vault/Log.md");
    expect(rec.readOnly).toBe(false);
  });
});
