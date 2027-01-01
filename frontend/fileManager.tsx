import React, { useState, useEffect } from "react";
import { request } from "./transport";
import { Segments, useConfirm } from "./ui";
type Row = {
  id: string;
  name: string;
  channel: string;
  source: string;
  origin: string;
  size: number;
  created_at: number;
  uploader: string;
};
type Stats = {
  same_volume: boolean;
  chat_data_bytes: number;
  lantalk_system_bytes: number;
  install_bytes: number;
  attachments_bytes: number;
  system_other_bytes: number;
  total: number;
  free: number;
  used: number;
  files: number;
  groups: { source: string; size: number }[];
};
const sources: Record<string, string> = {
  O: "공개",
  P: "비공개",
  D: "DM",
  schedule: "일정",
  wiki: "위키",
  archive: "삭제됨",
  pending: "미연결",
};
// Attachments that only their own screen lists; here they only take up space.
const unlisted: Record<string, string> = {
  memo: "개인 보관함",
  runbook: "절차서 증빙",
};
export const bytes = (n: number) =>
  n < 1024
    ? n + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KB"
      : n < 1073741824
        ? (n / 1048576).toFixed(1) + " MB"
        : (n / 1073741824).toFixed(2) + " GB";
export function FileManager() {
  const [tab, switchTab] = useState("files"),
    [rows, set] = useState<Row[]>([]),
    [stats, capacity] = useState<Stats>(),
    [filter, source] = useState("all"),
    [q, query] = useState(""),
    [sort, order] = useState("recent"),
    [selected, choose] = useState(new Set<string>()),
    [busy, wait] = useState(false),
    [err, error] = useState("");
  const { ask, dialog } = useConfirm();
  async function refresh(ids: string[] = []) {
    wait(true);
    error("");
    try {
      for (let i = 0; i < ids.length; i += 1000)
        await request("admin/files/delete", "POST", {
          file_ids: ids.slice(i, i + 1000),
        });
    } catch (e) {
      error(String(e));
    }
    try {
      choose(new Set());
      if (tab === "files") set(await request("admin/files"));
      else capacity(await request("admin/storage"));
    } catch (e) {
      error(String(e));
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, [tab]);
  const visible = rows
    .filter(
      (r) =>
        (filter === "all" || filter === r.source) &&
        [r.name, r.uploader, r.channel]
          .join(" ")
          .toLowerCase()
          .includes(q.toLowerCase()),
    )
    .sort((a, b) =>
      sort === "name"
        ? a.name.localeCompare(b.name)
        : sort === "size"
          ? b.size - a.size
          : b.created_at - a.created_at,
    );

  const allSelected = visible.length > 0 && selected.size === visible.length;
  return (
    <section className="fileManager">
      <div className="adminLine">
        <h3>파일 관리자</h3>
        <Segments
          label="파일 보기"
          value={tab}
          onChange={switchTab}
          disabled={busy}
          choices={{ files: "파일 목록", storage: "저장 용량" }}
        />
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      {tab === "files" ? (
        <>
          <div className="adminLine">
            <input
              aria-label="파일 검색"
              placeholder="파일명 · 채널 · 업로더"
              value={q}
              onChange={(e) => {
                query(e.target.value);
                choose(new Set());
              }}
            />
            <Segments
              label="정렬"
              value={sort}
              choices={{ recent: "최신", size: "크기", name: "이름" }}
              onChange={order}
            />
          </div>
          <div className="adminLine">
            {" "}
            <Segments
              label="소속"
              value={filter}
              choices={{ all: "전체", ...sources }}
              onChange={(v) => {
                source(v);
                choose(new Set());
              }}
            />
            <div className="fileOps">
              <button
                disabled={busy || !visible.length}
                aria-pressed={allSelected}
                onClick={() =>
                  choose(
                    selected.size === visible.length
                      ? new Set()
                      : new Set(visible.map((f) => f.id)),
                  )
                }
              >
                {allSelected ? "선택해제" : "전체선택"} ({visible.length})
              </button>
              <button
                className="danger"
                disabled={busy || !selected.size}
                onClick={() =>
                  ask({
                    title: "선택 파일 삭제",
                    detail:
                      selected.size +
                      "개 파일을 영구 삭제합니다. 첨부된 대화·일정·위키에는 '삭제된 파일입니다.'로 표시됩니다.",
                    action: () => void refresh([...selected]),
                  })
                }
              >
                삭제 ({selected.size})
              </button>
            </div>
          </div>
          <div className="adminList">
            <div className="stretchBody">
              {!busy && !visible.length && <p>표시할 파일이 없습니다.</p>}
              {visible.map((r) => (
                <label className="remember fileRow" key={r.id}>
                  <input
                    type="checkbox"
                    checked={selected.has(r.id)}
                    onChange={() => {
                      const next = new Set(selected);
                      if (!next.delete(r.id)) next.add(r.id);
                      choose(next);
                    }}
                  />
                  <span>
                    {r.name}
                    <small>
                      {sources[r.source]}
                      {r.channel
                        ? " · " + r.channel
                        : r.origin && r.origin !== r.source
                          ? " · " + sources[r.origin]
                          : ""}{" "}
                      · {r.uploader} ·{" "}
                      {new Date(r.created_at).toLocaleDateString("ko-KR")}
                    </small>
                  </span>
                  {bytes(r.size)}
                </label>
              ))}
            </div>
          </div>
        </>
      ) : (
        stats && !busy && <Storage stats={stats} />
      )}
      {busy && <small role="status">처리 중…</small>}
      {dialog}
    </section>
  );
}

function Storage({ stats: s }: { stats: Stats }) {
  const total = s.lantalk_system_bytes + s.attachments_bytes;
  const volumeApp = s.same_volume ? s.lantalk_system_bytes : s.chat_data_bytes;
  function usage(
    title: string,
    base: number,
    items: [string, number, string][],
  ) {
    const percent = (n: number) => (base ? (n / base) * 100 : 0);
    return (
      <section className="usage">
        <h4>
          {title}
          <b>{bytes(base)}</b>
        </h4>
        <div className="stack" aria-hidden="true">
          {items.map(([name, n, color]) => (
            <i
              key={name}
              style={{ width: percent(n) + "%", background: color }}
            />
          ))}
        </div>
        {items.map(([name, n, color]) => (
          <div className="legend" key={name}>
            <i style={{ background: color }} />
            {name}
            <b>{bytes(n)}</b>
            <span>
              {n && percent(n) < 0.01 ? "<0.01" : percent(n).toFixed(2)}%
            </span>
          </div>
        ))}
      </section>
    );
  }
  return (
    <div className="adminList storage">
      <div className="stretchBody">
        {usage("1. 전체 사용량", s.total, [
          ["시스템", s.system_other_bytes, "#8195ad"],
          ["랜톡 (설치파일·데이터)", volumeApp, "var(--brand)"],
          ["랜톡 (첨부파일)", s.attachments_bytes, "#e6a344"],
          ["남은 여유 공간", s.free, "#a1a1aa55"],
        ])}
        {!s.same_volume && (
          <small>
            데이터 드라이브 기준입니다. 다른 드라이브의 설치파일은 아래에만
            포함합니다.
          </small>
        )}
        {usage("2. 랜톡 사용량", total, [
          [
            "랜톡 시스템 (설치파일 · 채팅데이터 등)",
            s.lantalk_system_bytes,
            "var(--brand)",
          ],
          ["첨부파일", s.attachments_bytes, "#e6a344"],
        ])}
        <small>
          설치파일 {bytes(s.install_bytes)} · 채팅데이터 등{" "}
          {bytes(s.chat_data_bytes)}
        </small>
        <h4>첨부 원본 소속별 사용량</h4>
        <small>
          {Object.entries({ ...sources, ...unlisted })
            .map(
              ([k, name]) =>
                name +
                " " +
                bytes(s.groups.find((g) => g.source === k)?.size || 0),
            )
            .join(" · ")}
        </small>
      </div>
    </div>
  );
}
