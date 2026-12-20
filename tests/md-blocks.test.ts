import { describe, expect, it } from "vitest";
import {
  replaceLineRange,
  splitMarkdownIntoBlocks,
  toggleNthTaskCheckbox,
} from "../src/core/md-blocks";

describe("md-blocks live preview splitting & editing", () => {
  it("splits frontmatter, headings, callouts, code blocks, lists, and math without breaking fences", () => {
    const doc = [
      "---",
      'title: "Demo"',
      "---",
      "",
      "# Heading 1",
      "",
      "> [!abstract]- 摘要",
      "> Line 1",
      "> Line 2",
      "",
      "```python",
      "def foo():",
      "",
      "    return 1",
      "```",
      "",
      "- [ ] Task A",
      "  - [x] Subtask B",
      "",
      "$$",
      "y = a + bx",
      "$$",
    ].join("\n");

    const blocks = splitMarkdownIntoBlocks(doc);
    expect(blocks.map((b) => b.kind)).toEqual([
      "frontmatter",
      "heading",
      "callout",
      "code",
      "list",
      "math",
    ]);
    expect(blocks[3].raw).toContain("def foo():\n\n    return 1");
  });

  it("replaces a single block line range without touching surrounding blocks", () => {
    const doc = "# Title\n\nFirst para\n\nSecond para";
    const blocks = splitMarkdownIntoBlocks(doc);
    const updated = replaceLineRange(doc, blocks[1].startLine, blocks[1].endLine, "Updated\nmultiline para");
    expect(updated).toBe("# Title\n\nUpdated\nmultiline para\n\nSecond para");

    const removed = replaceLineRange(doc, blocks[1].startLine, blocks[1].endLine, "");
    expect(removed).toBe("# Title\n\nSecond para");
  });

  it("toggles the N-th task checkbox cleanly", () => {
    const raw = "- [ ] First\n  - [x] Second\n- [ ] Third";
    expect(toggleNthTaskCheckbox(raw, 0)).toBe("- [x] First\n  - [x] Second\n- [ ] Third");
    expect(toggleNthTaskCheckbox(raw, 1)).toBe("- [ ] First\n  - [ ] Second\n- [ ] Third");
  });
});
