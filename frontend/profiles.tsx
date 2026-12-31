import React, {
  useState,
  useContext,
  useEffect,
  createContext,
  useMemo,
  useRef,
} from "react";
import { request, desktop, uploadPhoto, type Profile } from "./transport";
import { Modal, Toast, useConfirm } from "./ui";
import { Cake, Mail, UsersRound, X } from "lucide-react";
import { useCopy } from "./copy";
import {
  PresetAvatar,
  allPresets,
  isPreset,
  presetGroups,
  presetStyleOf,
  presetStyles,
  presets,
  type PresetStyle,
} from "./avatarPresets";
const Context = createContext<{
  me: string;
  users: Map<string, Profile>;
  show: (id: string) => void;
  images: Map<string, Promise<string>>;
}>(null!);
export const useProfiles = () => useContext(Context);
export function Profiles({
  me,
  children,
  dm,
  status,
  rename,
}: {
  rename: (name: string) => void;
  me: string;
  children: React.ReactNode;
  dm: (id: string) => void;
  status: Record<string, string>;
}) {
  const [users, set] = useState(new Map<string, Profile>()),
    [id, show] = useState("");
  const images = useRef(new Map<string, Promise<string>>());
  useEffect(() => {
    let ticket = 0;
    function load() {
      const n = ++ticket;
      request("users")
        .then((rows: Profile[]) => {
          if (n !== ticket) return;
          set(new Map(rows.map((p) => [p.id, p])));
          const self = rows.find((p) => p.id === me);
          if (self) rename(self.display_name);
        })
        .catch(() => {});
    }
    load();
    window.addEventListener("lm-profiles", load);
    return () => {
      ticket++;
      window.removeEventListener("lm-profiles", load);
    };
  }, []);
  const p = users.get(id);
  // Stable, or every name and photo on screen redraws with the workspace.
  const context = useMemo(
    () => ({ me, users, show, images: images.current }),
    [me, users],
  );
  return (
    <Context.Provider value={context}>
      {children}
      {p && (
        <Modal
          label="사용자 정보"
          className="panel profile"
          close={() => show("")}
          title="사용자 정보"
          foot={
            <>
              <button
                type="button"
                data-dismiss
                data-focus
                onClick={() => show("")}
              >
                닫기
              </button>
              {me !== id && (
                <button
                  className="solid"
                  onClick={() => {
                    show("");
                    dm(id);
                  }}
                >
                  1:1 대화
                </button>
              )}
            </>
          }
        >
          <Photo id={id} large />
          <h2>{p.display_name}</h2>
          <p>
            @{p.username} · {p.role === "admin" ? "관리자" : "사용자"} ·{" "}
            {(
              { online: "온라인", away: "부재중", busy: "바쁨" } as Record<
                string,
                string
              >
            )[status[id]] || "오프라인"}
          </p>
          <Details key={id} profile={p} />
        </Modal>
      )}
    </Context.Provider>
  );
}
// Only what the person filled in; nothing when both are empty. The address is
// copied, never opened: the app navigates nowhere.
function Details({ profile }: { profile: Profile }) {
  const { note, copy } = useCopy("이메일을 복사했습니다.");
  const { email, birthday } = profile;
  return (
    <dl className="profileDetails">
      <div>
        <dt title="소속 그룹">
          <UsersRound aria-label="소속 그룹" />
        </dt>
        <dd>{profile.user_group || "미소속"}</dd>
      </div>
      {email && (
        <div>
          <dt title="이메일">
            <Mail aria-label="이메일" />
          </dt>
          <dd>{email}</dd>
          <button type="button" onClick={() => void copy(email)}>
            {note?.ok ? "복사됨" : "복사"}
          </button>
        </div>
      )}
      {birthday && (
        <div>
          <dt title="생년월일">
            <Cake aria-label="생년월일" />
          </dt>
          <dd>{birthdayText(birthday)}</dd>
        </div>
      )}
      {note && <Toast key={note.time} text={note.text} />}
    </dl>
  );
}
const birthdayText = (value: string) => {
  const [y, m, d] = value.split("-").map(Number);
  return y + "년 " + m + "월 " + d + "일";
};
export function Person({
  id,
  children,
}: {
  id: string;
  children: React.ReactNode;
}) {
  const ctx = useContext(Context);
  return (
    <button type="button" className="person" onClick={() => ctx.show(id)}>
      {children}
    </button>
  );
}
export function Photo({
  id,
  large = false,
  name = "",
}: {
  id: string;
  large?: boolean;
  name?: string;
}) {
  const { users, images } = useContext(Context),
    p = users.get(id),
    size = large ? "lg" : "sm",
    v = p?.avatar_version;
  const url = v
    ? "/api/v1/users/" + id + "/avatar?size=" + size + "&v=" + v
    : "";
  const [image, set] = useState<{ url: string; src: string }>();
  useEffect(() => {
    if (!desktop || !v) return;
    let valid = true;
    if (!images.has(url)) {
      if (images.size >= 256) images.delete(images.keys().next().value!);
      images.set(url, desktop.Avatar(id, size, v));
    }
    images
      .get(url)!
      .then((src) => {
        if (valid) set({ url, src });
      })
      .catch(() => images.delete(url));
    return () => {
      valid = false;
    };
  }, [url]);
  const src = desktop ? (image?.url === url ? image.src : "") : url;
  return (
    <span className={"avatar" + (large ? " large" : "")}>
      {src ? (
        <img alt="프로필 사진" src={src} />
      ) : !v && isPreset(p?.avatar_preset) ? (
        <PresetAvatar id={p!.avatar_preset!} />
      ) : (
        (p?.display_name || name || "?").slice(0, 1)
      )}
    </span>
  );
}
async function convert(f: File) {
  if (/\.(jpe?g|png|gif|webp|bmp|tiff?)$/i.test(f.name)) return f;
  const url = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (img.width * img.height > 24000000) throw Error("해상도가 너무 큽니다.");
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext("2d")!.drawImage(img, 0, 0);
    return await new Promise<Blob>((ok, bad) =>
      canvas.toBlob((b) => (b ? ok(b) : bad(Error("변환 실패"))), "image/png"),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
// The optional fields shared by the own profile and the account editor.
export function ProfileFields({
  email = "",
  birthday = "",
  group = "",
}: {
  email?: string;
  birthday?: string;
  group?: string;
}) {
  const date = useRef<HTMLInputElement>(null),
    [filled, fill] = useState(!!birthday);
  const { users } = useContext(Context);
  const names = [
    ...new Set(
      [...users.values()].map((u) => u.user_group || "").filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b, "ko"));
  return (
    <>
      <label>
        소속 그룹
        <input
          name="user_group"
          list="userGroupNames"
          maxLength={40}
          placeholder="예: 개발팀 (비워두면 미소속)"
          defaultValue={group}
        />
        <datalist id="userGroupNames">
          {names.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      </label>
      <label>
        이메일
        <input
          type="email"
          name="email"
          maxLength={254}
          placeholder="예: name@company.co.kr (선택)"
          defaultValue={email}
        />
      </label>
      <label>
        생년월일
        <span className="birthdayInput">
          <input
            ref={date}
            type="date"
            name="birthday"
            min="1900-01-01"
            max="2100-12-31"
            defaultValue={birthday}
            onInput={(e) => fill(!!e.currentTarget.value)}
          />
          {filled && (
            <button
              type="button"
              onClick={() => {
                date.current!.value = "";
                fill(false);
              }}
            >
              지우기
            </button>
          )}
        </span>
      </label>
    </>
  );
}
export function PhotoEditor() {
  const { me, users } = useContext(Context),
    { ask, dialog } = useConfirm();
  const [busy, wait] = useState(false),
    [err, error] = useState(""),
    [picking, pick] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const self = users.get(me);
  async function choose(id: string) {
    wait(true);
    error("");
    try {
      await request("auth/profile", "PATCH", { avatar_preset: id });
      window.dispatchEvent(new Event("lm-profiles"));
      pick(false);
    } catch (e) {
      error(String(e));
      pick(false);
    } finally {
      wait(false);
    }
  }
  async function update(f?: File) {
    wait(true);
    error("");
    try {
      if (!f) await request("users/me/avatar", "DELETE");
      else {
        if (f.size > 20 * 1024 * 1024)
          throw Error("사진은 20MB까지 가능합니다.");
        const blob = await convert(f);
        if (desktop) {
          const data = await new Promise<string>((ok, bad) => {
            const r = new FileReader();
            r.onerror = () => bad(Error("사진 읽기 실패"));
            r.onload = () => ok(String(r.result).split(",")[1]);
            r.readAsDataURL(blob);
          });
          await desktop.UploadAvatar(data);
        } else await uploadPhoto(blob);
      }
      window.dispatchEvent(new Event("lm-profiles"));
    } catch (e) {
      error(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="photoEditor">
      <Photo id={me} />
      <button
        type="button"
        className="outline"
        disabled={busy}
        onClick={() => file.current?.click()}
      >
        사진 변경
      </button>
      <input
        ref={file}
        hidden
        type="file"
        accept="image/*"
        disabled={busy}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void update(f);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        className="outline"
        disabled={busy}
        onClick={() => pick(true)}
      >
        캐릭터 선택
      </button>
      {(!!self?.avatar_version || !!self?.avatar_preset) && (
        <button
          type="button"
          className="outline"
          disabled={busy}
          onClick={() =>
            ask({
              title: "기본 프로필",
              detail: "사진과 캐릭터를 지우고 기본 프로필로 돌아갈까요?",
              action: () => void update(),
            })
          }
        >
          기본으로 되돌리기
        </button>
      )}
      {picking && (
        <PresetPicker
          // An uploaded photo hides the preset, so none is marked then.
          current={self?.avatar_version ? "" : (self?.avatar_preset ?? "")}
          busy={busy}
          choose={(id) => void choose(id)}
          close={() => pick(false)}
        />
      )}
      {err && (
        <small role="alert" className="fieldError">
          {err}
        </small>
      )}
      {dialog}
    </div>
  );
}
function PresetPicker({
  current,
  busy,
  choose,
  close,
}: {
  current: string;
  busy: boolean;
  choose: (id: string) => void;
  close: () => void;
}) {
  const [style, setStyle] = useState<PresetStyle>(() => presetStyleOf(current)),
    [group, set] = useState<string>("all"),
    [query, search] = useState("");
  const q = query.trim().normalize().toLowerCase();
  // When searching, show matching characters across all 4 art styles side by side.
  const shown = q
    ? allPresets.filter(
        (item) =>
          (group === "all" || item.group === group) &&
          (
            item.label +
            " " +
            item.words +
            " " +
            item.styleLabel +
            " " +
            item.id
          )
            .toLowerCase()
            .includes(q),
      )
    : allPresets.filter(
        (item) =>
          item.style === style && (group === "all" || item.group === group),
      );
  return (
    <Modal
      label="캐릭터 선택"
      className="panel presetPicker"
      close={close}
      title="캐릭터 선택"
      bar={
        <>
          <input
            aria-label="캐릭터·아이콘 검색"
            placeholder="캐릭터·아이콘 검색 (전체 화풍 208종)"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="presetTabs presetStyles" role="group" aria-label="화풍">
            {(Object.entries(presetStyles) as [PresetStyle, string][]).map(
              ([key, label]) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={!q && style === key}
                  onClick={() => {
                    setStyle(key);
                    if (q) search("");
                  }}
                >
                  {label}
                </button>
              ),
            )}
          </div>
          <div className="presetTabs" role="group" aria-label="분류">
            {[["all", "전체 (" + presets.length + ")"]]
              .concat(Object.entries(presetGroups))
              .map(([key, label]) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={group === key}
                  onClick={() => set(key)}
                >
                  {label}
                </button>
              ))}
          </div>
        </>
      }
      foot={
        <button type="button" data-dismiss onClick={close}>
          닫기
        </button>
      }
    >
      <div className="presetGrid">
        {shown.map((item) => (
          <button
            type="button"
            key={item.id}
            title={item.label + " · " + item.styleLabel}
            aria-label={item.label + " (" + item.styleLabel + ")"}
            aria-pressed={current === item.id}
            data-preset={item.id}
            disabled={busy}
            onClick={() => choose(item.id)}
          >
            <PresetAvatar id={item.id} decorative />
          </button>
        ))}
        {!shown.length && <p>검색 결과가 없습니다.</p>}
      </div>
    </Modal>
  );
}
