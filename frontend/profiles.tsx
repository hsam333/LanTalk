import React, {
  useState,
  useContext,
  useEffect,
  createContext,
  useMemo,
  useRef,
} from "react";
import { request, desktop, uploadPhoto, type Profile } from "./transport";
import { Modal, useConfirm } from "./ui";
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
          <button data-dismiss onClick={() => show("")}>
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
        </Modal>
      )}
    </Context.Provider>
  );
}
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
export function PhotoEditor() {
  const { me, users } = useContext(Context),
    { ask, dialog } = useConfirm();
  const [busy, wait] = useState(false),
    [err, error] = useState("");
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
      <label className="outline">
        사진 변경
        <input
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
      </label>
      {!!users.get(me)?.avatar_version && (
        <button
          disabled={busy}
          onClick={() =>
            ask({
              title: "사진 제거",
              detail: "기본 프로필로 돌아갈까요?",
              action: () => void update(),
            })
          }
        >
          사진 제거
        </button>
      )}
      {err && <small role="alert">{err}</small>}
      {dialog}
    </div>
  );
}
