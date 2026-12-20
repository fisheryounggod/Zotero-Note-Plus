/**
 * Zero-dependency syntax highlighter for fenced code blocks.
 * Supports JS/TS, Python, Stata, R, SQL, Bash/Shell, JSON, CSS, HTML/XML, LaTeX, YAML, C/Rust/Java.
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const KEYWORD_SETS: Record<string, Set<string>> = {
  js: new Set([
    "async", "await", "break", "case", "catch", "class", "const", "continue",
    "default", "delete", "do", "else", "export", "extends", "false", "finally",
    "for", "from", "function", "if", "import", "in", "instanceof", "interface",
    "let", "new", "null", "of", "private", "protected", "public", "readonly",
    "return", "static", "super", "switch", "this", "throw", "true", "try",
    "type", "typeof", "undefined", "var", "void", "while", "yield",
  ]),
  py: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue",
    "def", "del", "elif", "else", "except", "False", "finally", "for", "from",
    "global", "if", "import", "in", "is", "lambda", "None", "nonlocal", "not",
    "or", "pass", "raise", "return", "True", "try", "while", "with", "yield",
  ]),
  stata: new Set([
    "use", "clear", "gen", "generate", "egen", "replace", "drop", "keep",
    "merge", "append", "sort", "gsort", "by", "bys", "bysort", "reg", "regress",
    "reghdfe", "ivreghdfe", "xtset", "xtreg", "logit", "probit", "eststo",
    "esttab", "outreg2", "summarize", "sum", "tab", "tabulate", "local",
    "global", "foreach", "forvalues", "if", "in", "else", "capture", "quietly",
    "qui", "preserve", "restore", "save", "export", "import", "destring",
    "tostring", "encode", "decode", "label", "matrix", "return", "ereturn",
  ]),
  r: new Set([
    "if", "else", "repeat", "while", "function", "for", "in", "next", "break",
    "TRUE", "FALSE", "NULL", "Inf", "NaN", "NA", "library", "require", "return",
    "lm", "glm", "feols", "ggplot", "mutate", "filter", "select", "summarize",
    "group_by", "arrange", "left_join",
  ]),
  sql: new Set([
    "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "ON",
    "GROUP", "BY", "ORDER", "HAVING", "LIMIT", "OFFSET", "AS", "AND", "OR",
    "NOT", "IN", "IS", "NULL", "DISTINCT", "UNION", "ALL", "INSERT", "INTO",
    "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE", "INDEX", "DROP",
    "CASE", "WHEN", "THEN", "ELSE", "END", "COUNT", "SUM", "AVG", "MIN", "MAX",
    "select", "from", "where", "join", "left", "right", "inner", "on", "group",
    "by", "order", "having", "limit", "as", "and", "or", "not", "in", "is", "null",
  ]),
  sh: new Set([
    "if", "then", "else", "elif", "fi", "for", "do", "done", "while", "case",
    "esac", "in", "function", "local", "export", "return", "exit", "echo",
    "cd", "ls", "grep", "awk", "sed", "cat", "rm", "cp", "mv", "mkdir", "chmod",
  ]),
};

function resolveLangFamily(lang: string): string {
  const l = lang.trim().toLowerCase();
  if (["js", "jsx", "ts", "tsx", "javascript", "typescript", "java", "c", "cpp", "c++", "rust", "go", "swift"].includes(l)) return "js";
  if (["py", "python"].includes(l)) return "py";
  if (["stata", "do"].includes(l)) return "stata";
  if (["r", "rmd"].includes(l)) return "r";
  if (["sql", "sqlite", "postgres", "mysql"].includes(l)) return "sql";
  if (["sh", "bash", "zsh", "shell"].includes(l)) return "sh";
  if (["json", "jsonc"].includes(l)) return "json";
  if (["html", "xml", "svg", "xhtml"].includes(l)) return "html";
  if (["css", "scss", "less"].includes(l)) return "css";
  if (["tex", "latex"].includes(l)) return "tex";
  return "";
}

export function highlightCode(source: string, rawLang = ""): string {
  const family = resolveLangFamily(rawLang);
  if (!family) return escapeHtml(source);

  if (family === "html") {
    return escapeHtml(source).replace(
      /(&lt;!--[\s\S]*?--&gt;)|(&lt;\/?)([a-zA-Z][\w:-]*)([\s\S]*?)(\/?&gt;)/g,
      (_m, comment, open, tag, attrs, close) => {
        if (comment) return `<span class="np-tok-com">${comment}</span>`;
        const hiAttrs = String(attrs).replace(
          /([a-zA-Z_:][\w:.-]*)(=)(&quot;[^&]*?&quot;|&#39;[^&]*?&#39;)/g,
          '<span class="np-tok-attr">$1</span>$2<span class="np-tok-str">$3</span>',
        );
        return `${open}<span class="np-tok-kw">${tag}</span>${hiAttrs}${close}`;
      },
    );
  }

  if (family === "tex") {
    return escapeHtml(source).replace(
      /(%[^\n]*)|(\\[a-zA-Z]+)|([{}[\]])/g,
      (_m, com, cmd, brace) => {
        if (com) return `<span class="np-tok-com">${com}</span>`;
        if (cmd) return `<span class="np-tok-kw">${cmd}</span>`;
        return `<span class="np-tok-op">${brace}</span>`;
      },
    );
  }

  if (family === "json") {
    return escapeHtml(source).replace(
      /(&quot;(?:\\.|[^&\\])*?&quot;)(\s*:)?|\b(true|false|null)\b|\b(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g,
      (_m, str, colon, lit, num) => {
        if (str) {
          return colon
            ? `<span class="np-tok-attr">${str}</span>${colon}`
            : `<span class="np-tok-str">${str}</span>`;
        }
        if (lit) return `<span class="np-tok-kw">${lit}</span>`;
        if (num) return `<span class="np-tok-num">${num}</span>`;
        return _m;
      },
    );
  }

  const keywords = KEYWORD_SETS[family] || new Set<string>();
  const hashComments = ["py", "r", "sh"].includes(family);
  const dashComments = family === "sql";
  const slashComments = ["js", "stata", "css"].includes(family);

  const parts: string[] = [];
  if (slashComments) parts.push(`(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*)`);
  else if (hashComments) parts.push(`(#[^\\n]*)`);
  else if (dashComments) parts.push(`(--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)`);
  else parts.push(`(\\b\\B)`); // never matches

  // Strings
  parts.push(`("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)`);
  // Numbers
  parts.push(`\\b(0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b`);
  // Identifiers / Keywords / Function calls
  parts.push(`\\b([A-Za-z_][A-Za-z0-9_]*)(\\s*\\()?`);

  const regex = new RegExp(parts.join("|"), "g");
  let out = "";
  let lastIndex = 0;

  for (const match of source.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      out += escapeHtml(source.slice(lastIndex, idx));
    }
    const [full, com, str, num, ident, paren] = match;
    if (com) {
      out += `<span class="np-tok-com">${escapeHtml(com)}</span>`;
    } else if (str) {
      out += `<span class="np-tok-str">${escapeHtml(str)}</span>`;
    } else if (num) {
      out += `<span class="np-tok-num">${escapeHtml(num)}</span>`;
    } else if (ident) {
      if (keywords.has(ident)) {
        out += `<span class="np-tok-kw">${escapeHtml(ident)}</span>${escapeHtml(paren || "")}`;
      } else if (paren) {
        out += `<span class="np-tok-fn">${escapeHtml(ident)}</span>${escapeHtml(paren)}`;
      } else {
        out += escapeHtml(full);
      }
    } else {
      out += escapeHtml(full);
    }
    lastIndex = idx + full.length;
  }

  if (lastIndex < source.length) {
    out += escapeHtml(source.slice(lastIndex));
  }
  return out;
}
