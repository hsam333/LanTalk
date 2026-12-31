import React, { lazy, Suspense, useRef, useState } from "react";
import { FileText, Plus, X } from "lucide-react";
import { Combo } from "./combo";
import { request } from "./transport";
import { Modal, Segments, useConfirm } from "./ui";
import { bodyFiles, type Format } from "./wikiConv";
import type { RichHandle } from "./wikiRich";
import { normal } from "./wikiText";
import type { DraftInfo } from "./wikiDrafts";

export type WikiTemplate = {
  id: string;
  name: string;
  description: string;
  title_template: string;
  content: string;
  content_format?: Format;
  tags: string[];
  created_by: string;
  author_name: string;
  updated_by: string;
  editor_name: string;
  created_at: number;
  updated_at: number;
};
export type TemplateDraft = Pick<
  WikiTemplate,
  "name" | "description" | "title_template" | "content" | "tags"
> & { id?: string; content_format?: Format };
const Rich = lazy(() => import("./wikiRich"));

export const when = (ms: number) =>
  new Date(ms).toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
const today = () => {
  const d = new Date();
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
};
const builtin = (): TemplateDraft[] => [
  {
    id: "basic:blank",
    name: "빈 문서",
    description: "아무 내용 없이 시작합니다.",
    title_template: "",
    tags: [],
    content: "",
  },
  {
    id: "basic:meeting",
    name: "주간 회의록",
    description: "안건, 결정 사항, 할 일을 정리합니다.",
    title_template: "주간 회의록 " + today(),
    tags: ["회의록"],
    content:
      "## 회의 정보\n\n- 일시: " +
      today() +
      "\n- 장소: \n- 참석자: \n\n## 안건\n\n1. \n\n## 논의 내용\n\n\n## 결정 사항\n\n- \n\n## 할 일\n\n| 할 일 | 담당 | 기한 |\n| --- | --- | --- |\n|  |  |  |\n",
  },
  {
    id: "basic:manual",
    name: "업무 매뉴얼",
    description: "목적, 준비 사항, 절차를 순서대로 적습니다.",
    title_template: "",
    tags: ["매뉴얼"],
    content:
      "## 목적\n\n\n## 대상과 담당\n\n- 대상: \n- 담당: \n\n## 준비 사항\n\n- [ ] \n\n## 절차\n\n1. \n2. \n3. \n\n## 주의 사항\n\n- \n\n## 문의\n\n- \n",
  },
  {
    id: "basic:incident",
    name: "장애 대응 리포트",
    description: "영향, 시간순 경과, 원인, 재발 방지를 남깁니다.",
    title_template: "장애 리포트 " + today(),
    tags: ["장애"],
    content:
      "## 요약\n\n- 발생: " +
      today() +
      " \n- 복구: \n- 영향 범위: \n\n## 경과\n\n| 시각 | 내용 |\n| --- | --- |\n|  |  |\n\n## 원인\n\n\n## 조치\n\n- \n\n## 재발 방지\n\n- [ ] \n",
  },
];

export function NewDocument({
  parent,
  drafts,
  templates,
  start,
  resume,
  manage,
  close,
}: {
  parent: string;
  drafts: DraftInfo[];
  templates: WikiTemplate[];
  start: (template: TemplateDraft) => void;
  resume: (draft: DraftInfo) => void;
  manage: () => void;
  close: () => void;
}) {
  const [basics] = useState(builtin),
    [chosen, choose] = useState("basic:blank");
  const all: TemplateDraft[] = [...basics, ...templates];
  const current = all.find((t) => t.id === chosen) || basics[0];
  return (
    <Modal label="새 문서" className="panel wikiPicker wikiNew" close={close}>
      <header>
        <strong>{parent ? "하위 문서 추가" : "새 문서"}</strong>
        <button data-dismiss aria-label="닫기">
          <X />
        </button>
      </header>
      {parent && <p>상위 문서: {parent}</p>}
      {drafts.length > 0 && (
        <section>
          <h3>임시저장한 새 문서 {drafts.length}건</h3>
          <div className="wikiTargets">
            {drafts.map((d) => (
              <button key={d.key} className="choice" onClick={() => resume(d)}>
                <FileText />
                <span>
                  {d.title || "제목 없음"}
                  <small>{when(d.at)} 임시저장</small>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      <Combo
        label="템플릿"
        items={all.map((t) => ({
          id: t.id!,
          name: t.name,
          hint: t.description,
          find: t.tags.join(" "),
        }))}
        value={current.id!}
        onChange={choose}
        empty="찾는 템플릿이 없습니다."
      />
      <div className="wikiFoot">
        <button className="link" onClick={manage}>
          템플릿 관리
        </button>
        <button data-dismiss>취소</button>
        <button className="solid" onClick={() => start(current)}>
          작성 시작
        </button>
      </div>
    </Modal>
  );
}

export function TemplateManager({
  me,
  admin,
  templates,
  edit,
  changed,
  close,
}: {
  me: string;
  admin: boolean;
  templates: WikiTemplate[];
  edit: (template: TemplateDraft) => void;
  changed: (text: string) => void;
  close: () => void;
}) {
  const [busy, wait] = useState(false),
    [err, warn] = useState("");
  const { ask, dialog } = useConfirm();
  function remove(t: WikiTemplate) {
    ask({
      title: "템플릿 삭제",
      detail:
        "‘" + t.name + "’ 템플릿을 삭제합니다. 이미 만든 문서는 그대로입니다.",
      accept: "삭제",
      action: async () => {
        wait(true);
        warn("");
        try {
          await request("wiki/templates/" + t.id, "DELETE");
          changed("템플릿을 삭제했습니다.");
        } catch (e) {
          warn(e instanceof Error ? e.message : String(e));
        } finally {
          wait(false);
        }
      },
    });
  }
  return (
    <Modal
      label="템플릿 관리"
      className="panel wikiPicker wikiNew"
      close={close}
    >
      <header>
        <strong>템플릿 관리</strong>
        <button data-dismiss aria-label="닫기">
          <X />
        </button>
      </header>
      <p>팀이 함께 쓰는 템플릿입니다. 만든 사람과 관리자만 고칠 수 있습니다.</p>
      <div className="wikiTargets">
        {templates.map((t) => (
          <div className="wikiTemplate" key={t.id}>
            <span>
              <b>{t.name}</b>
              <small>
                {t.description && t.description + " · "}
                {t.author_name}
              </small>
            </span>
            {(admin || t.created_by === me) && (
              <>
                <button
                  disabled={busy}
                  aria-label={t.name + " 수정"}
                  onClick={() => edit(t)}
                >
                  수정
                </button>
                <button
                  className="danger"
                  disabled={busy}
                  aria-label={t.name + " 삭제"}
                  onClick={() => remove(t)}
                >
                  삭제
                </button>
              </>
            )}
          </div>
        ))}
        {!templates.length && (
          <p className="wikiEmpty">아직 만든 템플릿이 없습니다.</p>
        )}
      </div>
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <div className="wikiFoot">
        <button data-dismiss>닫기</button>
        <button
          className="solid"
          onClick={() =>
            edit({
              name: "",
              description: "",
              title_template: "",
              content: "",
              tags: [],
            })
          }
        >
          <Plus />새 템플릿 만들기
        </button>
      </div>
      {dialog}
    </Modal>
  );
}

const encoder = new TextEncoder();
export function TemplateForm({
  initial,
  close,
  done,
}: {
  initial: TemplateDraft;
  close: () => void;
  done: (text: string) => void;
}) {
  const [value, set] = useState(initial),
    [tags, setTags] = useState(initial.tags.join(", ")),
    [busy, wait] = useState(false),
    [err, warn] = useState("");
  const { ask, dialog } = useConfirm();
  const label = initial.id ? "템플릿 수정" : "새 템플릿";
  // The same choice as the document editor, which keeps it.
  const [editor, show] = useState<"rich" | "md">(() => {
    try {
      return localStorage.getItem("wikiEditorMode") === "md" ? "md" : "rich";
    } catch {
      return "rich";
    }
  });
  const [note, tell] = useState("");
  const rich = useRef<RichHandle>(null);
  const format: Format = value.content_format ?? (initial.content ? 0 : 1);
  const unsaved = "저장 형식으로 옮길 수 없는 편집이 있습니다: ";
  const dirty =
    JSON.stringify(value) !== JSON.stringify(initial) ||
    tags !== initial.tags.join(", ");
  async function save() {
    if (busy) return;
    const flushed = rich.current?.flush();
    if (flushed && !flushed.ok)
      return warn(unsaved + (flushed.issues[0]?.text || ""));
    const content = flushed?.source ?? value.content;
    const content_format = flushed?.format ?? format;
    if (bodyFiles(content, content_format).all.size)
      return warn("템플릿에는 본문 이미지나 첨부 링크를 포함할 수 없습니다.");
    const list = [
      ...new Set(
        tags
          .split(",")
          .map((t) => normal(t.replace(/^\s*#+/, "")))
          .filter(Boolean),
      ),
    ];
    const name = normal(value.name);
    if (!name) return warn("템플릿 이름을 입력하세요.");
    if (list.length > 10 || list.some((t) => Array.from(t).length > 30))
      return warn("태그는 10개까지, 각 30자까지 입력할 수 있습니다.");
    const body = {
      name,
      description: normal(value.description),
      title_template: normal(value.title_template),
      content,
      content_format,
      tags: list,
    };
    if (
      encoder.encode(content).length > 200000 ||
      encoder.encode(JSON.stringify(body)).length > 262144
    )
      return warn("본문이 너무 깁니다. 200KB 이하로 줄이세요.");
    wait(true);
    warn("");
    try {
      await request(
        "wiki/templates" + (initial.id ? "/" + initial.id : ""),
        initial.id ? "PATCH" : "POST",
        body,
      );
      done("템플릿을 저장했습니다.");
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
      wait(false);
    }
  }
  // Counts the last keystrokes the rich editor has not handed over yet.
  function changed() {
    const flushed = rich.current?.flush();
    return (
      dirty ||
      (!!flushed && (!flushed.ok || flushed.source !== initial.content))
    );
  }
  function leave() {
    if (!changed()) return close();
    ask({
      title: "템플릿 편집 취소",
      detail: "저장하지 않은 템플릿 내용을 버릴까요?",
      accept: "버리기",
      action: close,
    });
  }
  const field =
    (key: "name" | "description" | "title_template" | "content") =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      warn("");
      set({ ...value, [key]: e.target.value });
    };
  return (
    <Modal
      label={label}
      className="panel wikiPicker wikiForm"
      close={close}
      guard={() => {
        if (!changed()) return true;
        leave();
        return false;
      }}
    >
      <header>
        <strong>{label}</strong>
        <button aria-label="닫기" onClick={leave}>
          <X />
        </button>
      </header>
      <label>
        템플릿 이름
        <input
          name="template_name"
          maxLength={80}
          value={value.name}
          onChange={field("name")}
        />
      </label>
      <label>
        설명 (선택)
        <input
          name="template_description"
          maxLength={200}
          value={value.description}
          onChange={field("description")}
        />
      </label>
      <label>
        새 문서의 기본 제목 (선택)
        <input
          name="template_title"
          maxLength={200}
          value={value.title_template}
          onChange={field("title_template")}
        />
      </label>
      <label>
        태그 (쉼표로 구분, 선택)
        <input
          name="template_tags"
          value={tags}
          onChange={(e) => {
            warn("");
            setTags(e.target.value);
          }}
        />
      </label>
      <Segments
        label="편집기"
        choices={{ rich: "리치 편집", md: "마크다운 원문" }}
        value={editor}
        onChange={(next) => {
          const flushed = rich.current?.flush();
          if (flushed && !flushed.ok)
            return warn(unsaved + (flushed.issues[0]?.text || ""));
          show(next as "rich" | "md");
          try {
            localStorage.setItem("wikiEditorMode", next);
          } catch {}
        }}
      />
      {editor === "rich" ? (
        <Suspense fallback={<p className="wikiEmpty">편집기를 불러오는 중</p>}>
          <Rich
            ref={rich}
            templates
            label="템플릿 본문"
            content={value.content}
            format={format}
            files={[]}
            pages={[]}
            change={(saved) => {
              if (saved.ok)
                set((v) => ({
                  ...v,
                  content: saved.source,
                  content_format: saved.format,
                }));
            }}
            notice={tell}
            download={() => {}}
          />
        </Suspense>
      ) : (
        <label>
          본문 (마크다운)
          <textarea
            name="template_content"
            rows={9}
            spellCheck={false}
            value={value.content}
            onChange={field("content")}
          />
        </label>
      )}
      {note && <small role="status">{note}</small>}
      {err && (
        <p role="alert" className="warning">
          {err}
        </p>
      )}
      <div className="wikiFoot">
        <button disabled={busy} onClick={leave}>
          취소
        </button>
        <button className="solid" disabled={busy} onClick={() => void save()}>
          {busy ? "저장 중…" : "저장"}
        </button>
      </div>
      {dialog}
    </Modal>
  );
}
