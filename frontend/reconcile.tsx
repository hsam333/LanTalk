import React, { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  FileUp,
  Play,
  Sheet,
  X,
} from "lucide-react";
import {
  Engine,
  kinds,
  MAX_BYTES,
  MAX_ROWS,
  PAGE,
  tooLarge,
  type Encoding,
  type Kind,
  type Options,
  type PageResult,
  type Pair,
  type ResultRow,
  type Slot,
  type Summary,
  type TableInfo,
} from "./csvReconcile";
import { Combo } from "./combo";
import { useCopy } from "./copy";
import { saveTarget } from "./localSave";
import { usePrefs } from "./settings";
import { ToolWinBar, useSync } from "./popup";
import { Modal, RadioChips, Segments } from "./ui";
import { ToolHelp } from "./toolHelp";
import "./workspace.css";
import "./phase4.css";
import "./reconcile.css";

// The offline CSV reconciler. The two files are read and compared on this PC
// only; the window talks to the server for nothing but the end of the session.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const number = (n: number) => n.toLocaleString("ko-KR");
const slotNames = { a: "기준 파일", b: "비교 파일" };

type Call = <T>(method: string, ...args: unknown[]) => Promise<T>;
// A worker when it answers, the same engine in this thread when it does not.
function connect(): { call: Call; stop: () => void } {
  let worker: Worker | undefined,
    next = 0;
  const waiting = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >();
  const here = new Engine();
  const ready = new Promise<boolean>((resolve) => {
    try {
      worker = new Worker(new URL("./csvReconcile.worker.ts", import.meta.url), {
        type: "module",
      });
      const timer = setTimeout(() => resolve(false), 4000);
      worker.onmessage = ({ data }) => {
        if (!data.id) {
          clearTimeout(timer);
          resolve(true);
          return;
        }
        const job = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.error) job?.reject(Error(data.error));
        else job?.resolve(data.value);
      };
      worker.onerror = () => {
        clearTimeout(timer);
        resolve(false);
        for (const job of waiting.values())
          job.reject(Error("비교 작업이 중단됐습니다. 파일을 다시 선택하세요."));
        waiting.clear();
      };
      worker.postMessage({ id: 0, method: "ready", args: [] });
    } catch {
      resolve(false);
    }
  });
  return {
    call: async (method, ...args) => {
      if (await ready)
        return new Promise((resolve, reject) => {
          const id = ++next;
          waiting.set(id, { resolve, reject });
          worker!.postMessage({ id, method, args });
        });
      // Lets "비교하는 중" be painted before this thread is taken.
      await new Promise((r) => setTimeout(r, 30));
      return (here as any)[method](...args);
    },
    stop: () => worker?.terminate(),
  };
}

function FileSlot({
  slot,
  table,
  encoding,
  err,
  busy,
  load,
  reread,
  clear,
}: {
  slot: Slot;
  table?: TableInfo;
  encoding: Encoding;
  err: string;
  busy: boolean;
  load: (name: string, source: File | string) => void;
  reread: (e: Encoding) => void;
  clear: () => void;
}) {
  const [over, hover] = useState(false),
    [pasting, paste] = useState(false),
    [text, write] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const pasted = table?.encoding === "붙여넣기";
  return (
    <section
      className="csvSlot"
      aria-label={slotNames[slot]}
      data-over={over || undefined}
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes("Files")) hover(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) hover(false);
      }}
      onDrop={(e) => {
        // Read right here. The window's own handler would hand the file to the
        // desktop as an upload.
        e.preventDefault();
        e.stopPropagation();
        hover(false);
        const file = e.dataTransfer.files[0];
        if (file && !busy) load(file.name, file);
      }}
    >
      <header>
        <h3>{slotNames[slot]}</h3>
        {table ? (
          <b title={table.name}>{table.name}</b>
        ) : (
          <small>CSV · TSV 파일 선택 · 드롭, 또는 엑셀 표 붙여넣기</small>
        )}
        {table && (
          <button
            type="button"
            aria-label={slotNames[slot] + " 지우기"}
            title="지우기"
            disabled={busy}
            onClick={clear}
          >
            <X />
          </button>
        )}
      </header>
      <div>
        <button
          type="button"
          className="outline"
          disabled={busy}
          onClick={() => input.current!.click()}
        >
          <FileUp /> {table ? "다른 파일" : "파일 선택"}
        </button>
        <button
          type="button"
          className="outline"
          disabled={busy}
          onClick={() => paste(true)}
        >
          <ClipboardPaste /> {table ? "붙여넣기" : "엑셀 표 붙여넣기"}
        </button>
        {table && !pasted && (
          <Segments
            label="인코딩"
            choices={{ auto: "자동", "utf-8": "UTF-8", "euc-kr": "EUC-KR" }}
            value={encoding}
            onChange={(v) => reread(v as Encoding)}
            disabled={busy}
          />
        )}
        <input
          ref={input}
          hidden
          type="file"
          accept=".csv,.tsv,.txt"
          aria-label={slotNames[slot] + " 선택"}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) load(file.name, file);
          }}
        />
      </div>
      {table && (
        <small className="csvFacts">
          {table.encoding} · {table.delimiter} · {number(table.rows)}행 ·{" "}
          {number(table.header.length)}열
          {table.ragged > 0 && (
            <em>열 개수가 제목과 다른 행 {number(table.ragged)}개</em>
          )}
          {table.broken > 0 && (
            <em>
              읽지 못한 글자 {number(table.broken)}개. 인코딩을 확인하세요.
            </em>
          )}
        </small>
      )}
      {err && (
        <small role="alert" className="refused">
          {err}
        </small>
      )}
      {pasting && (
        <Modal
          label={slotNames[slot] + " 붙여넣기"}
          title={slotNames[slot] + " 붙여넣기"}
          className="panel chatExtra csvPaste"
          close={() => paste(false)}
          foot={
            <>
              <button type="button" data-dismiss>
                취소
              </button>
              <button
                type="button"
                className="solid"
                disabled={!text.trim()}
                onClick={() => {
                  paste(false);
                  load("붙여넣은 표", text);
                  write("");
                }}
              >
                불러오기
              </button>
            </>
          }
        >
          <label>
            엑셀에서 제목 행까지 복사해 붙여넣으세요.
            <textarea
              rows={12}
              spellCheck={false}
              value={text}
              onChange={(e) => write(e.target.value)}
            />
          </label>
        </Modal>
      )}
    </section>
  );
}

// "5, 6행" for the rows a key was found in.
const lineText = (list: number[]) =>
  list.slice(0, 8).map(number).join(", ") +
  (list.length > 8 ? ` 외 ${number(list.length - 8)}개` : "") +
  "행";
const Value = ({ text }: { text: string }) =>
  text === "" ? <i>빈 값</i> : <>{text}</>;

function Results({ sum, rows }: { sum: Summary; rows: ResultRow[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">기준 행</th>
          <th scope="col">비교 행</th>
          {sum.keys.map((k, i) => (
            <th scope="col" key={i} data-key>
              {k}
            </th>
          ))}
          {sum.columns.map((c, i) => (
            <th scope="col" key={i}>
              {c}
              {sum.columnChanges[i] > 0 && (
                <small>{number(sum.columnChanges[i])}건 변경</small>
              )}
            </th>
          ))}
          {!sum.columns.length && <th scope="col">비교한 열 없음</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.linesA[0] + "/" + r.linesB[0]}>
            <td>{r.linesA.length === 1 && number(r.linesA[0])}</td>
            <td>{r.linesB.length === 1 && number(r.linesB[0])}</td>
            {r.key.map((k, i) => (
              <th scope="row" key={i} title={k}>
                <Value text={k} />
              </th>
            ))}
            {r.kind === "duplicate" ? (
              <td colSpan={sum.columns.length || 1} className="csvRepeat">
                {r.linesA.length > 0 &&
                  `기준 ${number(r.linesA.length)}건 (${lineText(r.linesA)})`}
                {r.linesA.length > 0 && r.linesB.length > 0 && " · "}
                {r.linesB.length > 0 &&
                  `비교 ${number(r.linesB.length)}건 (${lineText(r.linesB)})`}
              </td>
            ) : (
              <>
                {sum.columns.map((_, i) => {
                  const x = r.a?.[i],
                    y = r.b?.[i];
                  return r.diff.includes(i) ? (
                    <td key={i} data-diff title={x + " → " + y}>
                      <del>
                        <Value text={x!} />
                      </del>{" "}
                      <span aria-hidden="true">→</span>{" "}
                      <ins>
                        <Value text={y!} />
                      </ins>
                    </td>
                  ) : (
                    <td key={i} title={x ?? y}>
                      {x ?? y}
                    </td>
                  );
                })}
                {!sum.columns.length && <td />}
              </>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const today = () =>
  new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replaceAll("-", "");

export function ReconcileApp({ exit }: { exit: () => void }) {
  usePrefs();
  // Only for the end of the session. Losing the server changes nothing here.
  useSync(exit, () => {});
  const engine = useRef<ReturnType<typeof connect>>(undefined);
  engine.current ??= connect();
  const call = engine.current.call;
  useEffect(() => () => engine.current!.stop(), []);

  const [tables, setTables] = useState<Partial<Record<Slot, TableInfo>>>({}),
    [encodings, setEncodings] = useState<Record<Slot, Encoding>>({
      a: "auto",
      b: "auto",
    }),
    [errs, setErrs] = useState<Record<Slot, string>>({ a: "", b: "" }),
    [busy, setBusy] = useState(""),
    [note, setNote] = useState<{ text: string; bad?: boolean }>();
  // By A's column: the column of B it is linked to, and its part in the key.
  const [links, setLinks] = useState<Record<number, number>>({}),
    [keys, setKeys] = useState<number[]>([]),
    [skipped, setSkipped] = useState<number[]>([]),
    [trim, setTrim] = useState(false),
    [ignoreCase, setIgnoreCase] = useState(false),
    [editing, edit] = useState(true);
  const [sum, setSum] = useState<Summary>(),
    [kind, setKind] = useState<Kind>("changed"),
    [query, setQuery] = useState(""),
    [page, setPage] = useState(0),
    [result, setResult] = useState<PageResult>(),
    [added, setAdded] = useState(true);
  const { note: copied, copy } = useCopy("요약을 복사했습니다.");
  const { a, b } = tables;

  // Whatever changes the question takes its old answer away.
  function stale() {
    setSum(undefined);
    setResult(undefined);
    setNote(undefined);
    edit(true);
  }
  async function work(text: string, run: () => Promise<void>) {
    setBusy(text);
    setNote(undefined);
    try {
      await run();
    } catch (e) {
      setNote({ text: message(e), bad: true });
    } finally {
      setBusy("");
    }
  }
  async function take(slot: Slot, read: () => Promise<TableInfo>) {
    setErrs((e) => ({ ...e, [slot]: "" }));
    setBusy("읽는 중…");
    try {
      const table = await read();
      stale();
      const next = { ...tables, [slot]: table };
      setTables(next);
      if (next.a && next.b) {
        const s = await call<{ links: Pair[]; key: number }>("suggest");
        setLinks(Object.fromEntries(s.links));
        setKeys(s.key < 0 ? [] : [s.key]);
        setSkipped([]);
      }
    } catch (e) {
      // The file shown until now is still the loaded one.
      setErrs((was) => ({ ...was, [slot]: message(e) }));
    } finally {
      setBusy("");
    }
  }
  const load = (slot: Slot) => (name: string, source: File | string) =>
    void take(slot, async () => {
      if (/\.xl\w*$/i.test(name))
        throw Error("엑셀 통합 문서는 읽지 못합니다. CSV로 저장한 뒤 선택하세요.");
      let data: Uint8Array | string = source as string;
      if (source instanceof File) {
        if (source.size > MAX_BYTES) throw Error(tooLarge);
        data = new Uint8Array(await source.arrayBuffer());
      }
      const table = await call<TableInfo>("load", slot, name, data);
      setEncodings((e) => ({ ...e, [slot]: "auto" }));
      return table;
    });
  const reread = (slot: Slot) => (encoding: Encoding) =>
    void take(slot, async () => {
      const table = await call<TableInfo>("reread", slot, encoding);
      setEncodings((e) => ({ ...e, [slot]: encoding }));
      return table;
    });
  const clear = (slot: Slot) => () => {
    void call("clear", slot);
    stale();
    setErrs((e) => ({ ...e, [slot]: "" }));
    setTables((t) => ({ ...t, [slot]: undefined }));
  };

  function link(i: number, j: number) {
    stale();
    const next = { ...links };
    // One column of B answers for one column of A.
    for (const k in next) if (next[k] === j) delete next[k];
    if (j < 0) delete next[i];
    else next[i] = j;
    setLinks(next);
    setKeys((list) => list.filter((k) => k in next));
  }
  const flip = (list: number[], i: number) =>
    list.includes(i) ? list.filter((x) => x !== i) : [...list, i].sort((x, y) => x - y);
  const linked = Object.keys(links).map(Number);
  const compared = linked.filter((i) => !keys.includes(i) && !skipped.includes(i));
  const pair = (i: number): Pair => [i, links[i]];
  const run = () =>
    work("비교하는 중…", async () => {
      const options: Options = {
        links: linked.map(pair),
        keys: keys.map(pair),
        compare: compared.map(pair),
        trim,
        ignoreCase,
      };
      const next = await call<Summary>("compare", options);
      setKind(
        (["changed", "onlyA", "onlyB", "duplicate"] as Kind[]).find((k) => next[k]) ??
          "same",
      );
      setQuery("");
      setPage(0);
      setResult(undefined);
      setSum(next);
      edit(false);
    });
  useEffect(() => {
    if (!sum) return;
    let live = true;
    const timer = setTimeout(
      () =>
        call<PageResult>("page", kind, query, page).then(
          (r) => live && setResult(r),
          (e) => live && setNote({ text: message(e), bad: true }),
        ),
      query ? 200 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sum, kind, query, page]);
  // A new page begins at its first row.
  const view = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (view.current) view.current.scrollTop = 0;
  }, [result]);

  async function store(name: string, data: Uint8Array, done: string) {
    const out = await saveTarget(name, "csv");
    if (!out) return;
    try {
      const saved = await out.write(data);
      setNote({ text: `‘${saved || name}’ 저장했습니다.` + done });
    } finally {
      await out.cancel();
    }
  }
  const saveDiff = () =>
    work("저장하는 중…", async () =>
      store(
        `CSV 차이 내역 ${today()}.csv`,
        await call<Uint8Array>("exportDiff"),
        "",
      ),
    );
  const saveMerged = () =>
    work("저장하는 중…", async () => {
      const m = await call<{
        data: Uint8Array;
        updated: number;
        added: number;
        duplicates: number;
      }>("exportMerged", added);
      await store(
        `CSV 보정 병합 ${today()}.csv`,
        m.data,
        ` 수정 ${number(m.updated)}행, 추가 ${number(m.added)}행.` +
          (m.duplicates
            ? ` 중복 키 ${number(m.duplicates)}개는 그대로 두었습니다.`
            : ""),
      );
    });
  const summaryText = () =>
    [
      "[CSV · 표 비교 결과]",
      `기준: ${a!.name} (${number(sum!.rowsA)}행)`,
      `비교: ${b!.name} (${number(sum!.rowsB)}행)`,
      `키: ${sum!.keys.join(" + ")}`,
      ...(Object.keys(kinds) as Kind[]).map((k) => `${kinds[k]}: ${number(sum![k])}건`),
    ].join("\n");

  const pages = result ? Math.max(1, Math.ceil(result.total / PAGE)) : 1;
  const unlinked = b
    ? b.header.filter((_, j) => !Object.values(links).includes(j))
    : [];
  const targets = [
    { id: "", name: "연결 안 함" },
    ...(b?.header.map((name, j) => ({ id: String(j), name, hint: b.sample[j] })) ?? []),
  ];
  const slot = (id: Slot) => (
    <FileSlot
      slot={id}
      table={tables[id]}
      encoding={encodings[id]}
      err={errs[id]}
      busy={!!busy}
      load={load(id)}
      reread={reread(id)}
      clear={clear(id)}
    />
  );
  return (
    <div className="workspace toolWin csvWin">
      <ToolWinBar icon={<Sheet aria-hidden="true" />} title="CSV · 표 비교" />
      <ToolHelp tool="reconcile" />
      <div className="modalBody">
        {/* Once there is a result the files step back to one line each. */}
        <div className="csvSlots" data-compact={(sum && !editing) || undefined}>
          {slot("a")}
          {slot("b")}
        </div>
        {!(a && b) && (
          <div className="emptyState">
            <Sheet aria-hidden="true" />
            <p>
              두 표를 불러오면 키를 기준으로 변경 · 누락 · 추가 · 중복을
              찾습니다.
            </p>
            <small>
              파일은 이 PC에서만 처리하며 서버로 보내지 않습니다. 파일당{" "}
              {MAX_BYTES / 1024 / 1024}MB · {number(MAX_ROWS)}행까지
            </small>
          </div>
        )}
        {a && b && (
          <section className="csvSetup" aria-label="비교 설정">
            {editing ? (
              <>
                <div className="csvColumns">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">키</th>
                        <th scope="col">비교</th>
                        <th scope="col">기준 파일의 열</th>
                        <th scope="col">비교 파일의 열</th>
                      </tr>
                    </thead>
                    <tbody>
                      {a.header.map((name, i) => (
                        <tr key={i}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={name + " 키로 사용"}
                              checked={keys.includes(i)}
                              disabled={!(i in links) || !!busy}
                              onChange={() => {
                                stale();
                                setKeys((list) => flip(list, i));
                              }}
                            />
                          </td>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={name + " 비교"}
                              checked={compared.includes(i)}
                              disabled={!(i in links) || keys.includes(i) || !!busy}
                              onChange={() => {
                                stale();
                                setSkipped((list) => flip(list, i));
                              }}
                            />
                          </td>
                          <td>
                            <b>{name}</b>
                            <small>{a.sample[i]}</small>
                          </td>
                          <td>
                            <Combo
                              label={name + "에 연결할 열"}
                              items={targets}
                              value={i in links ? String(links[i]) : ""}
                              onChange={(v) => link(i, v === "" ? -1 : Number(v))}
                              disabled={!!busy}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="csvOptions">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={trim}
                      onChange={(e) => {
                        stale();
                        setTrim(e.target.checked);
                      }}
                    />
                    앞뒤 공백 무시
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={ignoreCase}
                      onChange={(e) => {
                        stale();
                        setIgnoreCase(e.target.checked);
                      }}
                    />
                    대소문자 무시
                  </label>
                  <small>
                    {!linked.length
                      ? "이름이 같은 열이 없습니다. 비교 파일의 열을 연결하세요."
                      : !keys.length
                        ? "키로 사용할 열을 하나 이상 선택하세요."
                        : unlinked.length > 0 &&
                          "비교 파일에만 있는 열: " + unlinked.join(", ")}
                  </small>
                  <button
                    type="button"
                    className="solid"
                    disabled={!keys.length || !!busy}
                    onClick={() => void run()}
                  >
                    <Play /> 비교 실행
                  </button>
                </div>
              </>
            ) : (
              <div className="csvOptions">
                <small>
                  키: {keys.map((i) => a.header[i]).join(" + ")} · 비교{" "}
                  {number(compared.length)}열
                  {trim && " · 앞뒤 공백 무시"}
                  {ignoreCase && " · 대소문자 무시"}
                </small>
                <button type="button" className="outline" onClick={() => edit(true)}>
                  설정 변경
                </button>
              </div>
            )}
          </section>
        )}
        {sum && (
          <section className="csvResult" aria-label="비교 결과">
            {!editing && (
              <dl className="numberStrip">
                {(
                  [
                    ["기준 행", sum.rowsA],
                    ["비교 행", sum.rowsB],
                    ["차이", sum.changed + sum.onlyA + sum.onlyB],
                    ["중복 키", sum.duplicate],
                  ] as [string, number][]
                ).map(([name, n]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{number(n)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <div className="csvFilter">
              <RadioChips
                label="결과 종류"
                value={kind}
                onChange={(v) => {
                  setKind(v as Kind);
                  setPage(0);
                }}
                options={(Object.keys(kinds) as Kind[]).map((k) => [
                  k,
                  <>
                    {kinds[k]}
                    <span>{number(sum[k])}</span>
                  </>,
                ])}
              />
              <input
                type="search"
                aria-label="결과 검색"
                placeholder="키 · 값 검색"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
              />
            </div>
            <div className="csvTable" ref={view} tabIndex={0} aria-label="결과 표">
              {result?.rows.length ? (
                <Results sum={sum} rows={result.rows} />
              ) : (
                result && (
                  <p className="csvNone">
                    {query ? "찾는 행이 없습니다." : "해당하는 행이 없습니다."}
                  </p>
                )
              )}
            </div>
            <div className="csvPages">
              <span role="status">
                {result?.total
                  ? `${number(result.page * PAGE + 1)}–${number(
                      result.page * PAGE + result.rows.length,
                    )} / ${number(result.total)}건`
                  : "0건"}
              </span>
              <button
                type="button"
                className="outline"
                aria-label="이전 쪽"
                disabled={!result?.page}
                onClick={() => setPage(result!.page - 1)}
              >
                <ChevronLeft />
              </button>
              <span>
                {number((result?.page ?? 0) + 1)} / {number(pages)}
              </span>
              <button
                type="button"
                className="outline"
                aria-label="다음 쪽"
                disabled={!result || result.page + 1 >= pages}
                onClick={() => setPage(result!.page + 1)}
              >
                <ChevronRight />
              </button>
            </div>
          </section>
        )}
      </div>
      <div className="modalFoot">
        {busy ? (
          <small role="status" className="footNote">
            {busy}
          </small>
        ) : copied ? (
          <small role="status" className="footNote">
            {copied.text}
          </small>
        ) : (
          note && (
            <small
              role={note.bad ? "alert" : "status"}
              className={"footNote" + (note.bad ? " refused" : "")}
            >
              {note.text}
            </small>
          )
        )}
        <button
          type="button"
          disabled={!sum || !!busy}
          onClick={() => void copy(summaryText())}
        >
          <Copy /> 요약 복사
        </button>
        <button type="button" disabled={!sum || !!busy} onClick={() => void saveDiff()}>
          <Download /> 차이 내역 CSV 저장
        </button>
        <label className="check">
          <input
            type="checkbox"
            checked={added}
            disabled={!sum}
            onChange={(e) => setAdded(e.target.checked)}
          />
          신규 행 포함
        </label>
        <button type="button" disabled={!sum || !!busy} onClick={() => void saveMerged()}>
          <Download /> 보정 병합 CSV 저장
        </button>
      </div>
    </div>
  );
}
