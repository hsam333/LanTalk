// Small shared pieces of the wiki screens: document icons and body files.
import React, { useState } from "react";
import { Download, FileText, X } from "lucide-react";
import { Preview, Viewer } from "./extras";
import { bytes } from "./fileManager";
import { desktop, monitor, type FileMeta } from "./transport";
import { Modal } from "./ui";
import { wikiIcons } from "./wikiIcons";

const byId = new Map<string, React.ComponentType<any>>(
  wikiIcons.map((i) => [i.id, i.Icon]),
);
export function DocIcon({
  id,
  className,
}: {
  id?: string;
  className?: string;
}) {
  const Icon = byId.get(id || "") ?? FileText;
  return (
    <Icon
      aria-hidden="true"
      className={className}
      data-icon={id || undefined}
    />
  );
}

const groups = [
  ["", "전체"],
  ["folder", "폴더"],
  ["doc", "문서"],
  ["infra", "인프라"],
  ["team", "팀·일정"],
  ["misc", "기타"],
] as const;

export function IconPicker({
  value,
  pick,
  close,
}: {
  value: string;
  pick: (id: string) => void;
  close: () => void;
}) {
  const [group, show] = useState(""),
    [query, search] = useState("");
  const q = query.trim().toLowerCase();
  const found = wikiIcons.filter(
    (i) =>
      (!group || i.cat === group) &&
      (!q || (i.id + " " + [i.ko].flat().join(" ")).toLowerCase().includes(q)),
  );
  return (
    <Modal
      label="아이콘 선택"
      className="panel wikiPicker iconPicker"
      close={close}
    >
      <header>
        <strong>아이콘 선택</strong>
        <button data-dismiss aria-label="닫기">
          <X />
        </button>
      </header>
      <input
        data-focus
        aria-label="아이콘 검색"
        placeholder="아이콘 검색 (한글·영문)"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="iconGroups">
        {groups.map(([id, name]) => (
          <button key={id} aria-pressed={group === id} onClick={() => show(id)}>
            {name}
          </button>
        ))}
      </div>
      <div className="iconGrid">
        {found.map(({ id, ko, Icon }) => (
          <button
            key={id}
            data-id={id}
            title={[ko].flat()[0] + " · " + id}
            aria-label={id}
            aria-pressed={value === id}
            onClick={() => pick(id)}
          >
            <Icon />
          </button>
        ))}
        {!found.length && <p>찾는 아이콘이 없습니다.</p>}
      </div>
      <div className="iconFoot">
        <button onClick={() => pick("")}>기본값</button>
      </div>
    </Modal>
  );
}

// Saves an attachment the same way the attachment rows do: the desktop app asks
// where to put it, the browser downloads it from the signed-in server.
export async function saveFile(file: FileMeta, notice?: (t: string) => void) {
  try {
    if (desktop) {
      const id = crypto.randomUUID();
      await monitor(
        id,
        new AbortController().signal,
        () => {},
        () => desktop!.Download(file.id, file.name, id, file.size),
      );
      return;
    }
    const a = document.createElement("a");
    a.href = "/api/v1/files/" + file.id;
    a.download = file.name;
    a.click();
  } catch (e) {
    notice?.(String(e));
  }
}

// Page attachments in two groups: those the text does not use, and those it does.
export function BodyFiles({
  files,
  images,
  links,
  page,
  insert,
  remove,
}: {
  files: FileMeta[];
  images: Set<string>;
  links: Set<string>;
  page: string;
  insert?: (file: FileMeta) => void;
  remove?: (file: FileMeta, used: boolean) => void;
}) {
  const [shown, show] = useState<string>("");
  const active = files.filter((f) => !f.deleted);
  const used = active.filter((f) => images.has(f.id) || links.has(f.id));
  const free = active.filter((f) => !images.has(f.id) && !links.has(f.id));
  const pictures = active.filter((f) => f.preview);
  const gone = files.length - active.length;
  const row = (f: FileMeta, inBody: boolean) => (
    <div className="bodyFile" key={f.id} data-file-row={f.id}>
      {f.preview ? (
        <button
          type="button"
          className="bodyThumb"
          aria-label={f.name + " 크게 보기"}
          onClick={() => show(f.id)}
        >
          <Preview file={f} />
        </button>
      ) : (
        <FileText aria-hidden="true" />
      )}
      <span title={f.name}>{f.name}</span>
      <small>{bytes(f.size)}</small>
      {images.has(f.id) && <b>본문 이미지</b>}
      {links.has(f.id) && <b>본문 링크</b>}
      <button
        type="button"
        aria-label={f.name + " 다운로드"}
        onClick={() => void saveFile(f)}
      >
        <Download />
      </button>
      {!inBody && insert && (
        <button type="button" onClick={() => insert(f)}>
          본문에 삽입
        </button>
      )}
      {remove && (
        <button
          type="button"
          className="danger"
          aria-label={f.name + " 삭제"}
          onClick={() => remove(f, inBody)}
        >
          삭제
        </button>
      )}
    </div>
  );
  return (
    <>
      {free.length > 0 && (
        <div className="bodyFiles" data-group="free">
          <h3>
            문서 첨부 파일 <small>{free.length}</small>
          </h3>
          {free.map((f) => row(f, false))}
        </div>
      )}
      {used.length > 0 && (
        <div className="bodyFiles" data-group="used">
          <h3>
            본문 삽입 파일 <small>{used.length}</small>
          </h3>
          {used.map((f) => row(f, true))}
        </div>
      )}
      {gone > 0 && (
        <span className="deletedFile">
          삭제된 파일입니다.{gone > 1 && " (" + gone + "개)"}
        </span>
      )}
      {shown && (
        <Viewer
          files={pictures}
          start={pictures.findIndex((f) => f.id === shown)}
          page={page}
          close={() => show("")}
        />
      )}
    </>
  );
}

// The browser's own file dialog, for the editor's image and file buttons.
export const chooseFiles = () =>
  new Promise<File[]>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => resolve(Array.from(input.files || []));
    input.oncancel = () => resolve([]);
    input.click();
  });
