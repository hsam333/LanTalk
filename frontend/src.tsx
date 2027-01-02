/// <reference types="vite/client" />
import { Form, useConfirm } from "./ui";
import React, { lazy, Suspense, useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowRight,
  LockKeyhole,
  ShieldCheck,
  Server,
  LogOut,
  Check,
  Wifi,
  KeyRound,
} from "lucide-react";
import "./style.css";
import { NewPassword, Password, fields, Fingerprint } from "./password";
import { Workspace, UpdateCard } from "./workspace";
import { WebClientDownload } from "./webClientDownload";
import { WikiApp } from "./wiki";
import { CalendarApp } from "./calendar";
import { isToolWindow, toolWindows, type ToolWindow } from "./popup";
import {
  webConnect,
  stopWeb,
  configure,
  noteServerVersion,
  desktop,
  type UpdateInfo,
} from "./transport";
import { initDrop } from "./drop";
import "./phase9.css";
import "./phase10.css";
import "./phase11.css";
import "./phase30.css";
import { useMotion } from "./motion";
// Each of these has a window of its own, so the chat never loads their code.
const ToolboxApp = lazy(() =>
  import("./miniToolbox").then((m) => ({ default: m.ToolboxApp })),
);
const WhiteboardApp = lazy(() =>
  import("./whiteboard").then((m) => ({ default: m.WhiteboardApp })),
);
const DiagramApp = lazy(() =>
  import("./diagram").then((m) => ({ default: m.DiagramApp })),
);
const WorkHubApp = lazy(() =>
  import("./workhub").then((m) => ({ default: m.WorkHubApp })),
);
const ReconcileApp = lazy(() =>
  import("./reconcile").then((m) => ({ default: m.ReconcileApp })),
);
type Nearby = { Name: string; Address: string };
type Bridge = {
  PopoutChannel: () => Promise<string>;
  PopoutMode: () => Promise<string>;
  Discover: () => Promise<Nearby[]>;
  Resume: (address: string) => Promise<boolean>;
  // First connect pins the server (TOFU); a changed certificate is refused.
  Connect: (s: string) => Promise<{ Fingerprint: string; Trusted: boolean }>;
  Probe: (s: string) => Promise<{ Fingerprint: string; Trusted: boolean }>;
  Approve: (s: string) => Promise<void>;
  Disconnect: () => Promise<void>;
  Forget: () => Promise<void>;
  Request: (p: string, b: string) => Promise<string>;
  Watch: () => Promise<void>;
  Online: () => Promise<boolean>;
};
const native = (window as any).go?.main?.Client as Bridge | undefined;
let csrf = "";
configure(() => csrf);
async function api(path: string, data?: object) {
  const body = data ? JSON.stringify(data) : "";
  const result = native
    ? JSON.parse(await native.Request(path, body))
    : await (
        await fetch("/api/v1/" + path, {
          method: data ? (path === "auth/password" ? "PATCH" : "POST") : "GET",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: body || undefined,
        })
      ).json();
  if (result.csrf) csrf = result.csrf;
  noteServerVersion(result.server_version);
  if (result.error) throw Error(result.error);
  return result;
}
function App() {
  useMotion();
  const { ask, dialog } = useConfirm();
  const [popout, setPopout] = useState(""),
    [tool, setTool] = useState<"" | ToolWindow>("");
  const [me, account] = useState<any>(null);
  const [page, set] = useState("wait"),
    [addr, address] = useState(
      localStorage.getItem("address") || "https://localhost:8443",
    ),
    [fp, pin] = useState(""),
    [trusted, setTrusted] = useState(false),
    [err, error] = useState(""),
    [busy, loading] = useState(false),
    [person, who] = useState("");
  const [servers, list] = useState<Nearby[]>([]),
    [searching, search] = useState(false);
  const [update, offer] = useState<{
    info: UpdateInfo;
    done: (failure: string) => void;
  }>();
  // Before login, so that an old client never has to sign in first. Every way
  // out of this other than a restart carries on with the running version.
  async function launchUpdate() {
    const info = await desktop?.CheckClientUpdate().catch(() => undefined);
    if (!info?.Needed || !info.Available || !info.CanApply) return;
    const failure = await new Promise<string>((done) => offer({ info, done }));
    offer(undefined);
    if (failure) error(failure);
  }
  async function discover() {
    if (!native) return;
    search(true);
    try {
      list(await native.Discover());
    } catch {
      list([]);
    } finally {
      search(false);
    }
  }
  // The usual way in: pin on first contact, refuse a changed certificate.
  async function choose(value: string) {
    const r = await native!.Connect(value);
    pin(r.Fingerprint);
    await ready(value);
  }
  // Optional: look at the certificate first. Probe never pins by itself.
  async function inspect(value: string) {
    const r = await native!.Probe(value);
    pin(r.Fingerprint);
    setTrusted(r.Trusted);
    set("trust");
  }
  async function run(fn: () => Promise<void>) {
    loading(true);
    error("");
    try {
      await fn();
    } catch (e) {
      error(e instanceof Error ? e.message : String(e));
    } finally {
      loading(false);
    }
  }
  async function ready(value = addr) {
    if (native) {
      localStorage.setItem("address", value);
      await launchUpdate();
    }
    try {
      await api("setup/status");
      set("setup");
      return;
    } catch {}
    try {
      await online();
    } catch {
      set("login");
    }
  }
  async function online() {
    const { user, fingerprint } = await api("auth/me");
    user.address = native
      ? localStorage.getItem("address") || addr
      : location.origin;
    user.fingerprint = fingerprint || fp;
    who(user.DisplayName);
    account(user);
    if (user.MustChange) {
      set("change");
      return;
    }
    if (native) await native.Watch();
    else await webConnect();
    set("home");
  }
  useEffect(() => {
    void run(async () => {
      const params = new URLSearchParams(location.search);
      const mode = native ? await native.PopoutMode() : params.get("popout");
      if (isToolWindow(mode)) {
        setTool(mode);
        document.title = toolWindows[mode].title + " · 랜톡";
        try {
          await online();
        } catch {
          set("ended");
        }
        return;
      }
      const channel = native
        ? await native.PopoutChannel()
        : params.get("popout") === "1"
          ? params.get("channel")
          : "";
      if (channel) {
        setPopout(channel);
        try {
          await online();
        } catch {
          set("ended");
        }
        return;
      }
      if (!native) {
        await ready();
        return;
      }
      const saved = localStorage.getItem("address");
      if (saved) {
        try {
          if (await native.Resume(saved)) {
            await ready(saved);
            return;
          }
          if ((await native.Probe(saved)).Trusted) {
            await ready(saved);
            return;
          }
        } catch (e) {
          error(String(e));
        }
      }
      set("connect");
      void discover();
    });
  }, []);
  async function reset() {
    await native?.Disconnect();
    set("connect");
    pin("");
    error("");
    void discover();
  }
  async function submit(f: FormData) {
    const input = fields(f);
    if (page === "connect" && native) {
      await choose(addr);
      return;
    }
    if (page === "trust") {
      if (!trusted) await native!.Approve(fp);
      await ready();
      return;
    }
    if (page === "setup" || page === "change") {
      await api(page === "setup" ? "setup/admin" : "auth/password", input);
      set("login");
      return;
    }
    await api("auth/login", { ...input, remember: f.has("remember") });
    await online();
  }
  if (update)
    return (
      <div className="updateScreen">
        <UpdateCard
          info={update.info}
          skipLabel="건너뛰기"
          done={update.done}
        />
      </div>
    );
  if (page === "ended")
    return (
      <div className="welcome">
        세션이 종료되었거나 연결할 수 없습니다. 기본 창에서 다시 열어 주세요.
        {tool === "wiki" && (
          <p>편집 중이던 문서는 이 PC에 임시저장되어 다시 열면 이어집니다.</p>
        )}
      </div>
    );
  if (page === "home" && tool) {
    const App = {
      wiki: WikiApp,
      calendar: CalendarApp,
      toolbox: ToolboxApp,
      whiteboard: WhiteboardApp,
      diagram: DiagramApp,
      workhub: WorkHubApp,
      reconcile: ReconcileApp,
    }[tool];
    return (
      <Suspense fallback={<div className="welcome">불러오는 중…</div>}>
        <App
          user={me}
          exit={() => {
            stopWeb();
            set("ended");
          }}
        />
      </Suspense>
    );
  }
  if (page === "home")
    return (
      <Workspace
        user={me}
        popout={popout}
        changePassword={async (data) => {
          await api("auth/password", data);
          stopWeb();
          set("login");
        }}
        exit={async (logout: boolean) => {
          stopWeb();
          if (popout) {
            set("ended");
            return;
          }
          try {
            if (logout) await api("auth/logout", {});
          } finally {
            set(native && !logout ? "connect" : "login");
            if (!logout) {
              error("세션이 종료됐습니다. 다시 로그인하세요.");
              void discover();
            }
          }
        }}
      />
    );
  const title: Record<string, string> = {
    wait: "연결 확인 중",
    connect: "서버에 연결",
    trust: "서버 지문 확인",
    login: "로그인",
    setup: "첫 관리자 등록",
    change: "비밀번호 변경",
    home: person + "님, 반가워요",
  };
  const info: Record<string, string> = {
    connect:
      "목록에서 서버를 선택하거나 주소를 직접 입력하세요. 처음 연결하는 서버는 자동으로 신뢰합니다.",
    trust:
      "접속 주소에 해당하는 내부망 또는 외부망 지문을 서버 관리자와 대조하세요.",
    login: "발급받은 계정으로 로그인하세요.",
    setup: "서버에 표시된 설정 코드로 첫 계정을 만드세요.",
    change: "임시 비밀번호를 변경한 후 다시 로그인하세요.",
    home: "인증과 실시간 연결이 완료됐습니다.",
    wait: "",
  };
  const btn: Record<string, string> = {
    connect: "서버 연결",
    trust: trusted ? "이 서버로 연결" : "신뢰 및 연결",
    login: "로그인",
    setup: "관리자 등록",
    change: "변경 후 다시 로그인",
    home: "로그아웃",
  };
  const setup = page === "setup";
  return (
    <>
      <main>
        <aside>
          <div className="flex items-center gap-3 font-bold text-base">
            <img src="/favicon.svg" width={24} height={24} alt="" /> 랜톡
          </div>
          <svg viewBox="0 0 340 245" aria-hidden="true">
            <g fill="none" style={{ stroke: "var(--line-strong)" }} strokeDasharray="4 7">
              <circle cx="169" cy="122" r="111" />
              <circle cx="169" cy="122" r="89" />
            </g>
            <path
              style={{ fill: "var(--surface)", stroke: "var(--line-strong)" }}
              d="M49 62q0-20 20-20h148q20 0 20 20v65q0 20-20 20H109l-35 25v-25h-5q-20 0-20-20z"
            />
            <path
              style={{ stroke: "var(--muted)" }}
              strokeWidth="9"
              strokeLinecap="round"
              d="M80 78h98M80 104h52"
            />
            <path
              style={{ fill: "var(--brand)" }}
              d="M153 132q0-18 18-18h104q18 0 18 18v46q0 18-18 18h-6v20l-29-20h-69q-18 0-18-18z"
            />
            {[197, 222, 247].map((x) => (
              <circle key={x} cx={x} cy="155" r="6" style={{ fill: "var(--on-brand)" }} />
            ))}
            <path
              style={{ fill: "var(--brand-accent)" }}
              d="M280 30l5 15 15 5-15 5-5 15-5-15-15-5 15-5z"
            />
          </svg>
          <div>
            <h2>
              우리 팀의 대화,
              <br />
              내부망에서 안전하게.
            </h2>
            <p
              className="mt-2 text-xs"
              style={{ color: "var(--sidebar-muted)" }}
            >
              외부 인터넷 없이 사용하는 팀 메신저
            </p>
          </div>
        </aside>
        <article>
          <Form
            key={page}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void run(() => submit(f));
            }}
          >
            <div className="mark">
              {page === "home" ? (
                <Wifi />
              ) : page === "connect" ? (
                <Server />
              ) : page === "trust" ? (
                <ShieldCheck />
              ) : (
                <KeyRound />
              )}
            </div>
            <h1>{title[page]}</h1>
            <p className="mb-3 text-xs quiet">{info[page]}</p>
            <fieldset disabled={busy} className="space-y-2.5">
              {page === "connect" && (
                <>
                  <div className="flex justify-between text-xs font-semibold">
                    감지된 서버 목록
                    <button
                      type="button"
                      className="accent"
                      disabled={searching}
                      onClick={discover}
                    >
                      새로고침
                    </button>
                  </div>
                  <div className="space-y-2 max-h-40 overflow-auto">
                    {searching ? (
                      <p className="text-xs quiet">
                        내부망에서 서버를 찾고 있습니다…
                      </p>
                    ) : servers.length ? (
                      servers.map((s) => (
                        <button
                          key={s.Address}
                          type="button"
                          onClick={() => {
                            address(s.Address);
                            void run(() => choose(s.Address));
                          }}
                          className="serverChoice block w-full text-left px-2.5 py-1.5 rounded-md"
                        >
                          <b className="block truncate">{s.Name}</b>
                          <span className="text-xs accent">{s.Address}</span>
                        </button>
                      ))
                    ) : (
                      <p className="text-xs quiet">
                        검색된 서버가 없습니다. 주소를 직접 입력하세요.
                      </p>
                    )}
                  </div>
                  <label>
                    서버 주소
                    <input
                      required
                      type="url"
                      value={addr}
                      onChange={(e) => {
                        address(e.target.value);
                        error("");
                      }}
                    />
                  </label>
                </>
              )}
              {page === "trust" && (
                <div className="trustCard rounded-lg p-2.5 text-xs">
                  <p className="trustNote">
                    {trusted
                      ? "이미 신뢰된 서버입니다."
                      : "최초 연결 전 서버입니다."}
                  </p>
                  <b>{addr}</b>
                  <p className="mt-2 text-xs">SHA-256</p>
                  <code>
                    {fp.match(/.{1,4}/g)?.map((part, i) => (
                      <React.Fragment key={i}>
                        {i > 0 && " "}
                        <span className="fpGroup">{part}</span>
                      </React.Fragment>
                    ))}
                  </code>
                  <Fingerprint fp={fp} />
                </div>
              )}
              {setup && (
                <label>
                  설정 코드
                  <input
                    required
                    name="Code"
                    inputMode="numeric"
                    pattern="[0-9]{8}"
                    placeholder="8자리 숫자"
                  />
                </label>
              )}
              {(setup || page === "login") && (
                <label>
                  아이디
                  <input
                    required
                    name="Username"
                    autoComplete="username"
                    placeholder="영문, 숫자, 점, 밑줄, 하이픈"
                    pattern="[a-zA-Z0-9_.\-]{1,48}"
                  />
                </label>
              )}
              {setup && (
                <label>
                  표시 이름
                  <input required name="DisplayName" maxLength={48} />
                </label>
              )}
              {page === "change" && (
                <Password current name="Current" label="임시 비밀번호" />
              )}
              {(setup || page === "change") && (
                <NewPassword label={setup ? "비밀번호" : "새 비밀번호"} />
              )}
              {page === "login" && (
                <>
                  <Password label="비밀번호" current />
                  <label className="remember">
                    <input type="checkbox" name="remember" defaultChecked />
                    자동 로그인
                  </label>
                </>
              )}
              {err && (
                <p role="alert" className="text-xs refused">
                  {err}
                </p>
              )}
              {page !== "wait" && (
                <button className="primary" aria-busy={busy} disabled={busy}>
                  {busy ? "처리 중…" : btn[page]}
                  <ArrowRight size={18} />
                </button>
              )}
              {native && page === "connect" && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void run(() => inspect(addr))}
                >
                  인증서 확인
                </button>
              )}
              {native && page !== "connect" && (
                <button type="button" className="secondary" onClick={reset}>
                  {page === "trust" ? "취소" : "서버 변경"}
                </button>
              )}
              {native && page === "connect" && err.includes("저장된 지문") && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    ask({
                      title: "기존 신뢰 해제",
                      detail: "운영자에게 인증서 변경을 확인했나요?",
                      action: () => void run(() => native.Forget()),
                    });
                  }}
                >
                  기존 신뢰 해제
                </button>
              )}
            </fieldset>
            <footer>
              <LockKeyhole size={14} /> 내부망 전용 · 암호화 연결
            </footer>
          </Form>
        </article>
        {dialog}
      </main>
      {!native && <WebClientDownload variant="corner" />}
    </>
  );
}
// The quit confirmation lives above every view (workspace, update card and the
// pre-login page), because App returns some of them early. Main window only:
// the desktop emits lm:confirm-quit there, never to a popout.
function Root() {
  const { ask, dialog } = useConfirm();
  const open = useRef(false);
  useEffect(() => {
    const runtime = (window as any).runtime;
    if (!runtime?.EventsOn) return;
    const off = runtime.EventsOn("lm:confirm-quit", (count: number) => {
      if (open.current) return;
      open.current = true;
      ask({
        title: "전송 중인 작업이 있습니다",
        detail: `진행 중인 파일 전송 ${Number(count) || 0}건이 중단되고 임시 파일이 정리됩니다. 앱을 종료할까요?`,
        accept: "중단하고 종료",
        action: () => {
          void desktop?.ConfirmQuit?.();
        },
      });
    });
    return () => {
      if (typeof off === "function") off();
    };
  }, []);
  // The dialog closes by itself; allow the next prompt once it is gone.
  useEffect(() => {
    if (!dialog) open.current = false;
  }, [dialog]);
  return (
    <>
      <App />
      {dialog}
    </>
  );
}
initDrop();
createRoot(document.getElementById("root")!).render(<Root />);
