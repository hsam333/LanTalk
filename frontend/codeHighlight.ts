// Colours for code without any library: which language a text is in, its tokens
// line by line, and the words that changed between two lines. Everything here is
// plain text in and plain data out; the page makes its own elements from it, so
// nothing in a file can become markup. Runs in Node as well, for the tests.

export const languages = [
  ["json", "JSON"],
  ["xml", "XML / HTML"],
  ["yaml", "YAML"],
  ["ini", "INI / .env"],
  ["log", "로그"],
  ["markdown", "Markdown"],
  ["diff", "Diff"],
  ["sql", "SQL"],
  ["powershell", "PowerShell"],
  ["bash", "Bash / Shell"],
  ["batch", "Batch"],
  ["js", "JavaScript / TypeScript"],
  ["go", "Go"],
  ["python", "Python"],
  ["clike", "Java / C# / C / C++"],
  ["css", "CSS"],
] as const;
export type LangId = (typeof languages)[number][0] | "none";
// What a reader can choose: a language, its absence, or to have it found out.
export type LangChoice = LangId | "auto";
const names = new Map<string, string>(languages);
export const languageName = (id: LangChoice) =>
  id === "auto" ? "자동" : id === "none" ? "없음" : names.get(id)!;

// ---- Which language ------------------------------------------------------

const extensions: Record<string, string> = {
  json: "json jsonc",
  xml: "xml html htm svg xhtml csproj pom xsd xsl xslt vcxproj props config",
  yaml: "yml yaml",
  ini: "ini conf cfg env properties toml",
  log: "log",
  markdown: "md markdown",
  diff: "diff patch",
  sql: "sql",
  powershell: "ps1 psm1 psd1",
  bash: "sh bash zsh",
  batch: "bat cmd",
  js: "js jsx mjs cjs ts tsx",
  go: "go",
  python: "py",
  clike: "java kt cs c h cpp hpp rs",
  css: "css scss less",
  // A table of values: nothing in it is a word of a language.
  none: "csv tsv",
};
const byExtension = new Map<string, LangId>(
  Object.entries(extensions).flatMap(([id, list]) =>
    list.split(" ").map((x) => [x, id as LangId] as const),
  ),
);
const aliases: Record<string, string> = {
  json: "json json5 jsonl ndjson",
  xml: "xhtml html5 vue",
  ini: "dotenv",
  powershell: "powershell ps pwsh posh",
  bash: "shell shellscript console terminal",
  batch: "batch dos batchfile",
  js: "javascript typescript node",
  go: "golang",
  python: "python3 python2",
  clike: "csharp c# c++ cplusplus kotlin rust clike",
  css: "sass",
  markdown: "mdx",
  log: "logs",
  none: "none plain text txt plaintext nohighlight",
};
const byAlias = new Map<string, LangId>([
  ...byExtension,
  ...languages.map(([id]) => [id, id] as [string, LangId]),
  ...Object.entries(aliases).flatMap(([id, list]) =>
    list.split(" ").map((x) => [x, id as LangId] as const),
  ),
]);
export const isPlainTag = (tag: string) => byAlias.get(tag.trim().toLowerCase()) === "none";
// What the wiki writes behind the fence for a choice made there.
export const tagOf = (id: LangChoice): string | null =>
  id === "auto" ? null
  : id === "none" ? "plain"
  : ({ js: "javascript", clike: "java" } as Partial<Record<LangId, string>>)[id] ?? id;
// The word behind ``` as somebody wrote it. An unknown one is no language here,
// an empty one is not an answer at all.
export function resolveLangAlias(tag?: string | null): LangId | undefined {
  const word = (tag ?? "").trim().split(/[\s,{]/)[0].toLowerCase();
  if (!word) return;
  return byAlias.get(word) ?? "none";
}
export const extensionOf = (name: string) => {
  const file = name.split(/[\\/]/).pop()!.toLowerCase();
  // ".env" and "Dockerfile" are all extension.
  return file.slice(file.lastIndexOf(".") + 1);
};
export function languageOfName(name = ""): LangId | undefined {
  if (!name) return;
  const ext = extensionOf(name);
  if (/^(dockerfile|makefile)$/.test(ext)) return "bash";
  return byExtension.get(ext);
}

const HEAD = 8192;
// Looks at the beginning only. Every test walks the text once: patterns are
// tied to the start of a line and never repeat a group that can match in two
// ways.
export function detectLanguage(text: string, filename = ""): LangId {
  const named = languageOfName(filename);
  if (named) return named;
  const cut = text.length > HEAD;
  const head = (cut ? text.slice(0, HEAD) : text).replace(/^\ufeff/, "");
  const body = head.trim();
  if (!body) return "none";
  const has = (re: RegExp) => re.test(head);

  const bang = /^#![^\n]*/.exec(body)?.[0];
  if (bang) {
    if (/python/.test(bang)) return "python";
    if (/\b(node|deno|bun)\b/.test(bang)) return "js";
    if (/pwsh/.test(bang)) return "powershell";
    return "bash";
  }
  if (/^[[{]/.test(body)) {
    if (!cut)
      try {
        JSON.parse(body);
        return "json";
      } catch {}
    if (/^(\{\s*"(?:[^"\\\n]|\\.)*"\s*:|\[\s*[[{])/.test(body)) return "json";
  }
  if (/^<(\?xml|!doctype|!--|[a-z][\w:.-]*(\s[^<>]*)?\/?>)/i.test(body)) return "xml";
  if (
    has(/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/m) ||
    has(/^diff --git /m) ||
    has(/^--- [^\n]*\n\+\+\+ /m)
  )
    return "diff";

  const lines = head.split(/\r?\n/).filter((l) => l.trim()).slice(0, 200);
  const share = (re: RegExp) => lines.filter((l) => re.test(l)).length / lines.length;
  const levelled = lines.filter((l) => logLevel.test(l)).length;
  const stamped = lines.filter((l) => logTime.test(l)).length;
  if (stamped / lines.length >= 0.4 && (levelled || stamped > 2)) return "log";
  if (levelled && stamped && lines.some((l) => logStack.test(l))) return "log";

  if (/^\s*(@echo\s+(off|on)\b|setlocal\b)/im.test(head) || has(/^[ \t]*(rem|::)[ \t]/im) && has(/%\w+%|^[ \t]*(set|call|goto)\b/im))
    return "batch";
  const query = body.replace(/^(\s*(--[^\n]*(\n|$)|\/\*[^*]*\*+([^/*][^*]*\*+)*\/))+/, "").trimStart();
  if (
    /^(select\b[^;]*\bfrom\b|insert\s+into\b|update\s+[\w.[\]"`]+\s+set\b|delete\s+from\b|merge\s+into\b|with\s+\w+\s+as\s*\(|(create|alter|drop|truncate)\s+(or\s+replace\s+)?(temp\w*\s+|unique\s+|global\s+)*(table|view|index|procedure|function|sequence|trigger|database|schema|user)\b)/i.test(query)
  )
    return "sql";
  if (has(/^package [\w]+[ \t]*$/m) && has(/^(func|import|type|var|const)\b/m)) return "go";
  if (has(/^func (\([^)\n]*\) )?\w+\(/m) || has(/^[ \t]*\w+(, \w+)* := /m)) return "go";
  const shell =
    Number(has(/(^|[\s(=])\$(env:)?[A-Za-z_]\w*(\.\w+|\[|[ \t]*=[ \t])/m)) +
    Number(has(/\b(Get|Set|New|Remove|Write|Import|Export|Start|Stop|Invoke|Add|Test|Select|Where|ForEach|Out|ConvertTo|ConvertFrom)-[A-Z]\w+/)) * 2 +
    Number(has(/ -(eq|ne|gt|lt|ge|le|like|match|contains|notlike)\b/));
  if (shell >= 2) return "powershell";
  if (
    has(/^[ \t]*#[ \t]*(include|define|ifdef|ifndef|pragma)\b/m) ||
    has(/^(using|namespace) [\w.:]+;?[ \t]*\{?[ \t]*$/m) ||
    has(/^package [\w.]+;/m) ||
    has(/^import (static )?[\w.]+(\.\*)?;/m) ||
    has(/^[ \t]*(public|private|protected|internal)\s+[\w<>[\], ]+[({=;]?/m) ||
    has(/\b(System\.out\.|Console\.Write|std::|printf\()/) ||
    has(/\b(int|void)\s+main\s*\(/) ||
    has(/\bfn \w+\s*[(<]|\blet mut \w/)
  )
    return "clike";
  if (
    has(/^[ \t]*(async def|def|class) \w+[^\n{]*:[ \t]*(#[^\n]*)?$/m) ||
    has(/^from [\w.]+ import /m) ||
    (has(/^import [\w.]+( as \w+)?[ \t]*$/m) && !has(/[;{]/)) ||
    has(/^[ \t]*(if|elif|for|while|with|try|except)\b[^\n{;]*:[ \t]*$/m)
  )
    return "python";
  if (
    has(/^[ \t]*(export |declare )*(const|let|var) [\w${[]/m) ||
    has(/\bfunction\b[ \t]*\*?\w*[ \t]*\([^)\n]*\)[ \t]*\{/) ||
    has(/(\)|\w)[ \t]*=>[ \t]*[\w({[]/) ||
    has(/^[ \t]*(export |declare )*(interface|type|enum|class) \w+[^\n]*[{=][ \t]*$/m) ||
    has(/^import [^\n]* from ["']/m) ||
    has(/\b(console\.log|document\.\w+|require)\(/)
  )
    return "js";
  if (
    has(/(^|\n)[ \t]*(@media\b[^{\n]*|[.#:*@\w[][^{}\n;"]*)\{\s*(\/\*[^*]*\*\/\s*)?(--)?[a-z-]+[ \t]*:[^;{}\n]+;?/) &&
    !has(/^[ \t]*"/m)
  )
    return "css";
  if (
    has(/^[ \t]*(if|while|until) \[{1,2} |^[ \t]*(fi|done|esac)\b/m) ||
    has(/^[ \t]*\$[ \t]\w/m) ||
    has(/^[ \t]*(sudo|apt|apt-get|yum|dnf|curl|wget|docker|kubectl|git|npm|npx|pip|systemctl|chmod|chown|mkdir|grep|export|echo|tar|ssh|scp|source) [^\n]*[-./$"'=|]/m)
  )
    return "bash";
  if (
    has(/^#{1,6} \S/m) && (has(/^([-*+] |\d+\. |> |```)/m) || has(/\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\)/) || has(/^#{2,6} \S/m))
  )
    return "markdown";
  if (has(/^[ \t]*\[[^\]\n]+\][ \t]*$/m) && has(/^[ \t]*[\w.-]+[ \t]*=/m)) return "ini";
  if (lines.length > 1 && share(/^\s*([#;]|(export )?[A-Za-z_][\w.-]*\s*=)/) === 1) return "ini";
  const pair = /^\s*(- )?["']?[A-Za-z_][\w./-]*["']?:(\s+\S|\s*$)/;
  if (
    lines.length > 1 &&
    share(/^\s*(#|-( |$)|---$|\.\.\.$)|^\s*(- )?["']?[A-Za-z_][\w./-]*["']?:(\s|$)/) >= 0.8 &&
    lines.filter((l) => pair.test(l)).length > 1
  )
    return "yaml";
  return "none";
}

// ---- Tokens --------------------------------------------------------------

export type Kind =
  | "plain" | "kw" | "str" | "num" | "com" | "fn" | "type" | "tag" | "attr"
  | "op" | "key" | "err" | "warn" | "info";
export type Token = [kind: Kind, text: string];
export type Line = Token[];
export const MAX_CHARS = 200_000, MAX_LINES = 10_000;

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));
type Grammar = {
  // Patterns at the current place, the first that matches wins. All are sticky
  // and bounded by one pass.
  rules: [RegExp, Kind | ((m: RegExpExecArray, at: Cursor) => Kind)][];
};
type Cursor = {
  text: string;
  i: number;
  // The last token that was not blank, for what depends on the place.
  last: string;
  lastKind: Kind;
  depth: number;
  // Whether only blanks stand before this place in its line.
  first: boolean;
};

const number = /(?:0x[\da-f_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?)[a-z%]{0,5}/iy;
const ident = /[A-Za-z_$\u00aa-\uffff][\w$\u00aa-\uffff]*/y;
const ops = /[-+*/%=<>!&|^~?:;,.(){}[\]@#\\$`'"]/y;
const dq = /"(?:[^"\\\n]|\\[^])*(?:"|(?=\n)|$)/y;
const sq = /'(?:[^'\\\n]|\\[^])*(?:'|(?=\n)|$)/y;
const block = /\/\*[^]*?(?:\*\/|$)/y;
const slashes = /\/\/[^\n]*/y;

const named =
  (kw: Set<string>, types: Set<string>, loose = false) =>
  (m: RegExpExecArray, at: Cursor): Kind => {
    const word = loose ? m[0].toLowerCase() : m[0];
    if (kw.has(word) && at.last !== ".") return "kw";
    if (types.has(word)) return "type";
    const next = at.text[m.index + m[0].length];
    if (next === "(") return "fn";
    return /^[A-Z][a-z\d]/.test(m[0]) && !loose ? "type" : "plain";
  };

const js = named(
  words(`abstract any as async await break case catch class const continue debugger declare default delete do else enum
    export extends false finally for from function get if implements import in infer instanceof interface is keyof let
    namespace new null of override package private protected public readonly return satisfies set static super switch this
    throw true try type typeof undefined unique var void while with yield`),
  words("string number boolean bigint symbol object never unknown Promise Record Array Map Set"),
);
const go = named(
  words(`break case chan const continue default defer else fallthrough for func go goto if import interface map package
    range return select struct switch type var true false nil iota`),
  words(`bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16
    uint32 uint64 uintptr any`),
);
const python = named(
  words(`and as assert async await break class continue def del elif else except False finally for from global if import
    in is lambda match case None nonlocal not or pass raise return True try while with yield self`),
  words("int str float bool list dict set tuple bytes object Exception"),
);
const clike = named(
  words(`abstract as assert async await auto base break case catch class const constexpr continue crate data default
    defer delegate delete do dyn else enum event explicit export extends extern false final finally fn for foreach friend
    fun get goto if impl implements import in inline instanceof interface internal is let lock loop match mod module move
    mut mutable namespace native new nil noexcept null nullptr object of operator out override package params partial
    private protected pub public readonly ref register return sealed self set signed sizeof static struct super suspend
    switch synchronized template this throw throws trait transient true try typedef typename typeof union unsafe unsigned
    use using val var virtual void volatile when where while yield`),
  words(`bool boolean byte char decimal double float int long short string uint ulong ushort sbyte size_t wchar_t i8 i16
    i32 i64 isize u8 u16 u32 u64 usize f32 f64 str`),
);
const sql = named(
  words(`add all alter and any as asc before begin between by case cast check column commit constraint create cross
    current_date current_timestamp cursor database declare default delete desc distinct drop each else end escape except
    exec execute exists fetch first for foreign from full function grant group having if in index inner insert intersect
    into is join key left like limit merge minus natural next not null nvl of offset on only or order outer over partition
    primary procedure references replace return returning returns revoke right rollback row rownum rows schema select
    sequence set sysdate table temporary then to top trigger truncate union unique update use using values view when
    where while with`),
  words(`bigint binary bit blob boolean char clob date datetime decimal double float int integer interval long nchar
    number numeric nvarchar nvarchar2 real serial smallint text time timestamp timestamptz tinyint uuid varbinary varchar
    varchar2`),
  true,
);
const powershell = named(
  words(`begin break catch class continue data do dynamicparam else elseif end enum exit filter finally for foreach from
    function if in param process return switch throw trap try until using while`),
  words(""),
  true,
);
const shellWords = words(`if then else elif fi for while until do done case esac in function select time return exit break
  continue local export readonly declare unset set shift trap source alias eval exec`);
const shellCommands = words(`apt apt-get awk base64 cat cd chmod chown cp curl cut date df diff dnf docker du echo env
  find git go grep gunzip gzip head hostname id ip jq kill kubectl less ln ls make mkdir mktemp mv nc netstat node npm npx
  openssl ping pip printf ps pwd python python3 read rm rsync scp sed sleep sort ssh ss sudo systemctl tail tar tee test
  touch tr uname uniq unzip useradd wc wget whoami xargs yum zip`);
const batchWords = words(`call cd cls copy defined del dir do echo else endlocal equ exist exit for geq goto gtr if in leq
  lss md mkdir move neq nul not off on pause popd pushd rd ren rmdir set setlocal shift start title type xcopy robocopy
  errorlevel`);
const yamlWords = words("true false null yes no on off ~");

const grammars: Partial<Record<LangId, Grammar>> = {
  json: {
    rules: [
      [/"(?:[^"\\\n]|\\[^])*"(?=\s*:)/y, "key"],
      [dq, "str"],
      [slashes, "com"],
      [block, "com"],
      [/-?\d[\d.]*(?:e[+-]?\d+)?/iy, "num"],
      [/\b(?:true|false|null)\b/y, "kw"],
      [/[{}[\]:,]+/y, "op"],
    ],
  },
  xml: {
    rules: [
      [/<!--[^]*?(?:-->|$)/y, "com"],
      [/<!\[CDATA\[[^]*?(?:\]\]>|$)/y, "str"],
      [/<[!?][^>]*>?/y, "com"],
      [/<\/?[\w:.-]+/y, (_, at) => ((at.depth = 1), "tag")],
      [/\/?>/y, (_, at) => (at.depth ? ((at.depth = 0), "tag") : "plain")],
      [/"[^"]*"?|'[^']*'?/y, (_, at) => (at.depth ? "str" : "plain")],
      [/[\w:@.#*()[\]-]+(?=\s*=)/y, (_, at) => (at.depth ? "attr" : "plain")],
      [/&#?\w{1,12};/y, "num"],
      [/[^<>"'&=\s][^<>"'&=\n]*/y, "plain"],
    ],
  },
  js: {
    rules: [
      [slashes, "com"],
      [block, "com"],
      [/`(?:[^`\\]|\\[^])*`?/y, "str"],
      [dq, "str"],
      [sq, "str"],
      // A slash starts a pattern where no value stands before it.
      [
        /\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y,
        (_, at) => (divides(at) ? "plain" : "str"),
      ],
      [/@\w+/y, "attr"],
      [number, "num"],
      [/[A-Za-z_$\u00aa-\uffff][\w$\u00aa-\uffff]*(?=\s*:(?!:))/y, (m, at) => (/^[{,]$/.test(at.last) || at.first ? "key" : js(m, at))],
      [ident, js],
    ],
  },
  go: {
    rules: [
      [slashes, "com"], [block, "com"], [/`[^`]*`?/y, "str"], [dq, "str"], [sq, "str"],
      [number, "num"], [ident, go],
    ],
  },
  python: {
    rules: [
      [/#[^\n]*/y, "com"],
      [/[rbuf]{0,2}"""[^]*?(?:"""|$)/iy, "str"],
      [/[rbuf]{0,2}'''[^]*?(?:'''|$)/iy, "str"],
      [/[rbuf]{0,2}"(?:[^"\\\n]|\\[^])*"?/iy, "str"],
      [/[rbuf]{0,2}'(?:[^'\\\n]|\\[^])*'?/iy, "str"],
      [/@[\w.]+/y, (_, at) => (at.first ? "attr" : "op")],
      [number, "num"],
      [ident, python],
    ],
  },
  clike: {
    rules: [
      [slashes, "com"], [block, "com"],
      [/#[ \t]*[a-z]+/y, (_, at) => (at.first ? "kw" : "op")],
      [/"""[^]*?(?:"""|$)/y, "str"],
      [/[$@]*"(?:[^"\\\n]|\\[^])*"?/y, "str"],
      [/'(?:[^'\\\n]|\\.[^'\n]{0,8})'/y, "str"],
      [/@\w+/y, "attr"],
      [number, "num"],
      [ident, clike],
    ],
  },
  sql: {
    rules: [
      [/--[^\n]*/y, "com"], [block, "com"],
      [/n?'(?:[^']|'')*'?/iy, "str"],
      [/"[^"\n]*"?|`[^`\n]*`?|\[[\w ]+\]/y, "key"],
      [/[:@]\w+|\$\{?\w+\}?/y, "attr"],
      [number, "num"],
      [ident, sql],
    ],
  },
  powershell: {
    rules: [
      [/<#[^]*?(?:#>|$)/y, "com"],
      [/#[^\n]*/y, "com"],
      [/@"[^]*?(?:\n"@|$)/y, "str"],
      [/@'[^]*?(?:\n'@|$)/y, "str"],
      [/"(?:[^"`]|`[^]|"")*"?/y, "str"],
      [/'(?:[^']|'')*'?/y, "str"],
      [/\$(?:\{[^}\n]{0,200}\}|[\w:]+|[$?^_])/y, "key"],
      [/\[[\w.]+(?:\[\])?\]/y, "type"],
      [/[A-Za-z]+-[A-Za-z]\w*/y, "fn"],
      [/-(?:eq|ne|gt|lt|ge|le|like|notlike|match|notmatch|contains|notcontains|in|notin|replace|split|join|and|or|not|is|as|f)\b/iy, "kw"],
      [/-[A-Za-z]\w*/y, "attr"],
      [number, "num"],
      [ident, powershell],
    ],
  },
  bash: {
    rules: [
      [/(?<!\S)#[^\n]*/y, "com"],
      [/"(?:[^"\\]|\\[^])*"?/y, "str"],
      [/'[^']*'?/y, "str"],
      [/\$(?:\{[^}\n]{0,200}\}|\w+|[@*#?$!-])/y, "key"],
      [/--?[A-Za-z][\w-]*/y, (m, at) => (m.index && /\s/.test(at.text[m.index - 1]) ? "attr" : "plain")],
      [/[A-Za-z_]\w*(?==)/y, "key"],
      [
        /[A-Za-z_./~\u00aa-\uffff][\w./~:@%+,\u00aa-\uffff-]*/y,
        (m, at) =>
          shellWords.has(m[0]) ? "kw"
          : shellCommands.has(m[0]) && (at.first || /^([|;&(`]+|\$\(|sudo|xargs|then|do|else|\$)$/.test(at.last)) ? "fn"
          : "plain",
      ],
      [number, "num"],
    ],
  },
  batch: {
    rules: [
      [/(?:rem\b|::)[^\n]*/iy, (_, at) => (at.first ? "com" : "plain")],
      [/:[\w-]+/y, (_, at) => (at.first || /^(goto|call)$/i.test(at.last) ? "type" : "plain")],
      [/"[^"\n]*"?/y, "str"],
      [/%%~?\w+|%[^%\s]+%|![^!\s]+!|%~?[\w*]+/y, "key"],
      [/\/[a-z]+\b/iy, "attr"],
      [number, "num"],
      [/@?[A-Za-z_\u00aa-\uffff][\w.\u00aa-\uffff-]*/y, (m) => (batchWords.has(m[0].replace("@", "").toLowerCase()) ? "kw" : "plain")],
    ],
  },
  css: {
    rules: [
      [block, "com"],
      [/(?<!\S)\/\/[^\n]*/y, "com"],
      [dq, "str"], [sq, "str"],
      [/@[\w-]+/y, "kw"],
      [/#[\da-f]{3,8}\b/iy, (_, at) => (at.depth && at.last === ":" || /^[,(]$/.test(at.last) ? "num" : "tag")],
      [/\{/y, (_, at) => ((at.depth++, "op"))],
      [/\}/y, (_, at) => ((at.depth = Math.max(0, at.depth - 1)), "op")],
      [/-?(?:\d*\.)?\d+[a-z%]*/iy, "num"],
      [/!important/y, "kw"],
      // A name before a colon, when what follows ends like a value.
      [/[$-]?[\w-]+(?=[ \t]*:[^{}]{0,300}?[;}])/y, (_, at) => (/^([{;}])$/.test(at.last) || at.first ? (at.depth ? "key" : "tag") : "plain")],
      [/[\w-]+(?=\()/y, "fn"],
      [/[.#]?[\w-]+/y, (_, at) => (at.depth && at.last === ":" ? "plain" : at.depth && !/^[{;}]$/.test(at.last) ? "plain" : "tag")],
    ],
  },
  yaml: {
    rules: [
      [/(?<!\S)#[^\n]*/y, "com"],
      [/(?:---|\.\.\.)(?=\s|$)/y, (_, at) => (at.first ? "op" : "plain")],
      [/(?:"[^"\n]*"|'[^'\n]*'|[^\s#:,[\]{}"'&*!|>-][^\n#:]{0,200})(?=:(?:\s|$))/y, (_, at) => (at.first || /^[-{,?]$/.test(at.last) ? "key" : "plain")],
      [dq, "str"], [/'(?:[^'\n]|'')*'?/y, "str"],
      [/[&*][\w-]+|!{1,2}[\w./-]*/y, "type"],
      [/-?\d[\d_.]*(?:e[+-]?\d+)?(?=\s*(?:$|[\n,\]}#]))/iy, "num"],
      [/[-:,[\]{}|>?]/y, "op"],
      [/[^\s,[\]{}#:][^\n,[\]{}#:]*/y, (m) => (yamlWords.has(m[0].trim().toLowerCase()) ? "kw" : "str")],
    ],
  },
  ini: {
    rules: [
      [/(?<!\S)[#;][^\n]*/y, "com"],
      [/\[[^\]\n]*\]+/y, (_, at) => (at.first ? "type" : "plain")],
      [/(?<=^[ \t]*)[^\s=:#;[][^=:\n]*(?=[=:])/my, "key"],
      [/[=:]/y, "op"],
      [/"(?:[^"\\\n]|\\.)*"?|'[^'\n]*'?/y, "str"],
      [/(?:true|false|yes|no|on|off|null)(?=\s*(?:\n|$))/iy, "kw"],
      [/-?\d[\d.]*(?=\s*(?:\n|$|[,;#]))/y, "num"],
      [/[^\s"'#;=:][^\n"'#;]*/y, "plain"],
    ],
  },
};
// After a value a slash divides.
const divides = (at: Cursor) =>
  at.lastKind === "num" || at.lastKind === "str" || /[\w$)\]}]$/.test(at.last) && at.lastKind !== "kw";

const blank = /\s+/y;
function scan(text: string, g: Grammar): Token[] {
  const out: Token[] = [];
  const at: Cursor = { text, i: 0, last: "", lastKind: "plain", depth: 0, first: true };
  const push = (kind: Kind, s: string) => {
    const end = out[out.length - 1];
    if (end && end[0] === kind) end[1] += s;
    else out.push([kind, s]);
  };
  while (at.i < text.length) {
    blank.lastIndex = at.i;
    const gap = blank.exec(text);
    if (gap) {
      push("plain", gap[0]);
      if (gap[0].includes("\n")) at.first = true;
      at.i += gap[0].length;
      continue;
    }
    let size = 0, kind: Kind = "plain";
    for (const [re, give] of g.rules) {
      re.lastIndex = at.i;
      const m = re.exec(text);
      if (!m || !m[0]) continue;
      kind = typeof give === "string" ? give : give(m, at);
      // A pattern that only looked like one leaves its first sign behind.
      size = re.source.startsWith("\\/(?:[^/") && kind === "plain" ? 1 : m[0].length;
      break;
    }
    if (!size) {
      ops.lastIndex = at.i;
      kind = ops.test(text) ? "op" : "plain";
      size = text.codePointAt(at.i)! > 0xffff ? 2 : 1;
    }
    const s = text.slice(at.i, at.i + size);
    push(kind, s);
    at.i += size;
    at.first = false;
    if (kind !== "com") {
      at.last = s;
      at.lastKind = kind;
    }
  }
  return out;
}

// -- Languages that are read line by line.
const logTime = /^\W{0,3}(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[/.-]\w{2,3}[/.-]\d{2,4}|\d{1,2}:\d{2}:\d{2}|[A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2})/;
const logLevel = /\b(ERROR|FATAL|CRITICAL|SEVERE|WARN|WARNING|INFO|DEBUG|TRACE|NOTICE)\b/;
const logStack = /^\s+at [\w$.<>/]+\(|^\s*(Caused by:|Traceback |\.\.\. \d+ more)|^\s+File "[^"\n]*", line \d+/;
const logRules: [RegExp, Kind][] = [
  [/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?/y, "com"],
  [/\b(?:ERROR|ERR|FATAL|CRITICAL|SEVERE|FAIL|FAILED|PANIC)\b|\b[A-Za-z_$][\w$.]{0,80}(?:Exception|Error)\b/y, "err"],
  [/\b(?:WARN|WARNING)\b/y, "warn"],
  [/\b(?:INFO|NOTICE|OK|SUCCESS|DEBUG|TRACE)\b/y, "info"],
  [/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'(?!\w)/y, "str"],
  [/\b(?:0x[\da-f]+|\d+(?:\.\d+)*)\b/iy, "num"],
  [/[\w$\u00aa-\uffff]+/y, "plain"],
];
function logLine(line: string): Line {
  if (logStack.test(line)) return [["err", line]];
  return byRules(line, logRules);
}
// No line that a person wrote is this long, and brackets that never close make
// the patterns look ahead to its end again and again.
const LONG = 5000;
function byRules(line: string, rules: [RegExp, Kind][]): Line {
  const out: Line = [];
  if (line.length > LONG) return [["plain", line]];
  let i = 0;
  while (i < line.length) {
    let size = 1, kind: Kind = "plain";
    for (const [re, k] of rules) {
      re.lastIndex = i;
      const m = re.exec(line);
      if (!m || !m[0]) continue;
      size = m[0].length;
      kind = k;
      break;
    }
    const s = line.slice(i, i + size), end = out[out.length - 1];
    if (end && end[0] === kind) end[1] += s;
    else out.push([kind, s]);
    i += size;
  }
  return out;
}
const markdownInline: [RegExp, Kind][] = [
  [/\\./y, "plain"],
  [/`[^`\n]+`/y, "str"],
  [/\*\*[^*\n]+\*\*|__[^_\n]+__/y, "type"],
  [/!?\[\[?[^\]\n]*\]\]?(?:\([^)\n]*\))?/y, "fn"],
  [/<\/?[a-z][^>\n]*>/iy, "tag"],
  [/https?:\/\/[^\s)>]+/y, "fn"],
  [/~~[^~\n]+~~/y, "com"],
  [/[\w\u00aa-\uffff]+/y, "plain"],
  [/\|/y, "op"],
];
function markdownLines(lines: string[]): Line[] {
  let fence = "";
  return lines.map((line) => {
    const mark = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) {
        fence = "";
        return [["com", line]];
      }
      return line ? [["str", line]] : [];
    }
    if (mark) {
      fence = mark;
      return [["com", line]];
    }
    if (/^#{1,6}(\s|$)/.test(line)) return [["kw", line]];
    if (/^[ \t]*>/.test(line)) return [["com", line]];
    if (/^[ \t]*([-*_][ \t]*){3,}$/.test(line)) return [["op", line]];
    const lead = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/.exec(line)?.[0] ?? "";
    return [...(lead ? [["op", lead] as Token] : []), ...byRules(line.slice(lead.length), markdownInline)];
  });
}
const diffLine = (line: string): Line => {
  if (!line) return [];
  if (/^(diff |index |new file|deleted file|rename |similarity |--- |\+\+\+ |Index: |={5,})/.test(line)) return [["key", line]];
  if (line.startsWith("@@")) return [["info", line]];
  return [[line[0] === "+" ? "str" : line[0] === "-" ? "err" : "plain", line]];
};

const newline = /\r\n|\r|\n/;
export const splitLines = (text: string) => text.split(newline);
function breakLines(tokens: Token[]): Line[] {
  const out: Line[] = [[]];
  for (const [kind, text] of tokens)
    text.split("\n").forEach((part, i) => {
      if (i) out.push([]);
      if (part) out[out.length - 1].push([kind, part]);
    });
  return out;
}
const bare = (lines: string[]): Line[] => lines.map((l) => (l ? [["plain", l]] : []));
// The tokens of every line. A very large text stays as it is rather than hold
// up the window.
export function highlight(
  text: string, lang: LangId, max: { chars: number; lines: number } = { chars: MAX_CHARS, lines: MAX_LINES },
): Line[] {
  const lines = splitLines(text);
  if (lang === "none" || text.length > max.chars || lines.length > max.lines) return bare(lines);
  if (lang === "log") return lines.map(logLine);
  if (lang === "diff") return lines.map(diffLine);
  if (lang === "markdown") return markdownLines(lines);
  return breakLines(scan(lines.join("\n"), grammars[lang]!));
}

// The parts of a regular expression: groups, classes, repeats and escapes.
export function highlightPattern(pattern: string): Line {
  return byRules(pattern, [
    [/\\[bBAZzG]/y, "warn"],
    [/\\(?:k<\w+>|u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|p\{[^}]*\}|.)/iy, "fn"],
    [/\[\^?(?:\\.|[^\]\\])*\]?/y, "str"],
    [/\((?:\?(?:<?[=!]|:|<\w+>))?|\)/y, "kw"],
    [/(?:[*+?]|\{\d+(?:,\d*)?\})[?+]?/y, "num"],
    [/[\^$]/y, "warn"],
    [/\|/y, "err"],
    [/\./y, "str"],
  ]);
}

// ---- What changed --------------------------------------------------------

export type Range = [from: number, to: number];
const pieces = (s: string) => s.match(/[A-Za-z\d_]+|[가-힣]+|\s+|[^]/gu) ?? [];
// The changed words of two versions of one line, or nothing when the lines have
// too little in common for that to help.
export function diffWords(before: string, after: string): { before: Range[]; after: Range[] } | undefined {
  if (before === after) return { before: [], after: [] };
  if (before.length > 2000 || after.length > 2000) return;
  const a = pieces(before), b = pieces(after);
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const keepA = new Array<boolean>(x.length).fill(false), keepB = new Array<boolean>(y.length).fill(false);
  if (x.length * y.length <= 160_000) {
    const w = y.length + 1, best = new Uint16Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        best[i * w + j] = x[i] === y[j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
    for (let i = 0, j = 0; i < x.length && j < y.length; )
      if (x[i] === y[j]) keepA[i++] = keepB[j++] = true;
      else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) i++;
      else j++;
  }
  const size = (list: string[]) => list.reduce((n, s) => n + (s.trim() ? s.length : 0), 0);
  const common = size(a.slice(0, head)) + size(a.slice(a.length - tail)) + size(x.filter((_, i) => keepA[i]));
  if (common * 3 < Math.max(size(a), size(b))) return;
  const ranges = (list: string[], keep: boolean[]): Range[] => {
    const out: Range[] = [];
    let at = list === x ? size0(a, head) : size0(b, head);
    list.forEach((s, i) => {
      const end = out[out.length - 1];
      // One blank between two changed words belongs to the change.
      const bridge = keep[i] && !s.trim() && i > 0 && !keep[i - 1] && i + 1 < list.length && !keep[i + 1];
      if (!keep[i] || bridge) {
        if (end && end[1] === at) end[1] += s.length;
        else out.push([at, at + s.length]);
      }
      at += s.length;
    });
    return out;
  };
  return { before: ranges(x, keepA), after: ranges(y, keepB) };
}
const size0 = (list: string[], n: number) => {
  let at = 0;
  for (let i = 0; i < n; i++) at += list[i].length;
  return at;
};
// Which removed line became which added line within one changed stretch, in
// order. Lines with nothing in common stay alone.
export function pairLines(dels: string[], adds: string[]): [number, number][] {
  const n = dels.length, m = adds.length;
  if (!n || !m) return [];
  if (n * m > 3600) {
    return n === m ? dels.map((_, i) => [i, i]) : [];
  }
  const bag = (s: string) => {
    const map = new Map<string, number>();
    for (const w of pieces(s.slice(0, 400))) if (w.trim()) map.set(w, (map.get(w) ?? 0) + 1);
    return map;
  };
  const size = (b: Map<string, number>) => [...b].reduce((k, [w, c]) => k + w.length * c, 0);
  const A = dels.map(bag), B = adds.map(bag), sa = A.map(size), sb = B.map(size);
  const like = (i: number, j: number) => {
    if (!sa[i] || !sb[j]) return 0;
    let common = 0;
    for (const [w, c] of A[i]) common += Math.min(c, B[j].get(w) ?? 0) * w.length;
    return (2 * common) / (sa[i] + sb[j]);
  };
  const w = m + 1, best = new Float64Array((n + 1) * w), score = new Float64Array(n * m);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const s = like(i, j);
      score[i * m + j] = s;
      best[i * w + j] = Math.max(best[(i + 1) * w + j], best[i * w + j + 1], s >= 0.4 ? s + best[(i + 1) * w + j + 1] : 0);
    }
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    const s = score[i * m + j];
    if (s >= 0.4 && best[i * w + j] === s + best[(i + 1) * w + j + 1]) out.push([i++, j++]);
    else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}

// Cuts tokens where a marked range begins or ends.
export type Painted = [kind: Kind, text: string, marked: number];
export function paint(line: Line, ranges: Range[]): Painted[] {
  const out: Painted[] = [];
  let at = 0, r = 0;
  for (const [kind, text] of line) {
    let i = 0;
    while (i < text.length) {
      while (r < ranges.length && ranges[r][1] <= at + i) r++;
      const range = ranges[r], here = at + i;
      const inside = !!range && range[0] <= here;
      const stop = !range ? Infinity : inside ? range[1] : range[0];
      const end = Math.min(text.length, stop - at);
      out.push([kind, text.slice(i, end), inside ? r + 1 : 0]);
      i = end;
    }
    at += text.length;
  }
  return out;
}

// ---- Files and fences ----------------------------------------------------

const textFiles = words(`txt md markdown json jsonc xml html htm yaml yml toml ini conf cfg env properties log csv tsv sql
  ps1 psm1 sh bash bat cmd js jsx mjs cjs ts tsx go py java kt cs c h cpp hpp rs rb php css scss diff patch dockerfile
  makefile`);
export const MAX_PREVIEW = 1024 * 1024;
export const isTextFile = (f: { name: string; size: number }) =>
  f.size <= MAX_PREVIEW && textFiles.has(extensionOf(f.name));

export const notText = "텍스트 파일이 아니어서 내용을 볼 수 없습니다.";
export function decodeText(bytes: Uint8Array): { text: string; encoding: string } {
  for (const [label, x, y] of [["utf-16le", 0xff, 0xfe], ["utf-16be", 0xfe, 0xff]] as const)
    if (bytes[0] === x && bytes[1] === y)
      return { text: new TextDecoder(label).decode(bytes), encoding: "UTF-16" };
  // No encoding of a text file has a zero byte apart from those two.
  if (bytes.includes(0)) throw Error(notText);
  for (const [label, encoding] of [["utf-8", "UTF-8"], ["euc-kr", "EUC-KR"]])
    try {
      return { text: new TextDecoder(label, { fatal: true }).decode(bytes), encoding };
    } catch {}
  throw Error(notText);
}

// Plain notes with ``` blocks in them: the text between stays as it was typed.
export type Part = { code: false; text: string } | { code: true; text: string; lang: string };
export function splitFences(text: string): Part[] {
  if (!/^[ \t]{0,3}```/m.test(text)) return text ? [{ code: false, text }] : [];
  const out: Part[] = [];
  let plain: string[] = [], code: string[] | undefined, lang = "", fence = "";
  const flush = () => {
    const s = plain.join("\n").replace(/^\n+|\n+$/g, "");
    if (s.trim()) out.push({ code: false, text: s });
    plain = [];
  };
  for (const line of splitLines(text)) {
    const mark = /^[ \t]{0,3}(`{3,})([^`]*)$/.exec(line);
    if (code) {
      if (mark && mark[1].length >= fence.length && !mark[2].trim()) {
        out.push({ code: true, text: code.join("\n"), lang });
        code = undefined;
      } else code.push(line);
    } else if (mark) {
      flush();
      [fence, lang] = [mark[1], mark[2].trim()];
      code = [];
    } else plain.push(line);
  }
  if (code) out.push({ code: true, text: code.join("\n"), lang });
  flush();
  return out;
}
