import { Form, Segments } from "./ui";
import React, { useEffect, useState, useSyncExternalStore } from "react";
import {
  Bell,
  Users,
  FolderOpen,
  LogOut,
  BellOff,
  Moon,
  Sun,
  Settings,
  UserRound,
  Monitor,
  SlidersHorizontal,
  Webhook,
} from "lucide-react";
import { APP_VERSION, desktop, request, type NativePrefs } from "./transport";
import { Password, NewPassword, fields } from "./password";
import "./settings.css";
import { Accounts } from "./phase4";
import { FileManager } from "./fileManager";
import { WebhooksAdmin } from "./webhooksAdmin";
import { PhotoEditor, ProfileFields, useProfiles } from "./profiles";

const system = matchMedia("(prefers-color-scheme: dark)");
const fonts: Record<string, string> = {
  malgun: '"Malgun Gothic"',
  system: "system-ui",
  gulim: "Gulim",
  dotum: "Dotum",
  nanum: '"NanumGothic", "나눔고딕"',
  pretendard: "Pretendard",
};
// Stored choices keep their 0.14 names; only the rendered size is denser.
const sizes: Record<string, string> = {
  "13": "12px",
  "15": "13px",
  "16.5": "16px",
};
const defaults = {
  theme: "light",
  font: "malgun",
  size: "15",
  density: "normal",
  motion: "no",
  enter: "enter",
  clock: "12",
  scope: localStorage.alerts === "no" ? "off" : "all",
  sound: "yes",
};
type Key = keyof typeof defaults;
export const pref = (key: Key) => localStorage.getItem(key) || defaults[key];
let revision = 0;
// Phase 32 (D6): keep the native caption and window background in step with the
// chosen theme. Only a real preference change gets here (wikiPrint's temporary
// light switch edits dataset.theme directly), the last pair is remembered so no
// call repeats, and every failure is silent (web, mocks, older Windows).
let nativeKey = "";
function syncNative(mode: string, effective: "light" | "dark") {
  const key = mode + "/" + effective;
  if (key === nativeKey) return;
  const rt = (window as any).runtime;
  if (!rt) return;
  nativeKey = key;
  try {
    if (mode === "light") rt.WindowSetLightTheme?.();
    else if (mode === "dark") rt.WindowSetDarkTheme?.();
    else rt.WindowSetSystemDefaultTheme?.();
    if (effective === "dark") rt.WindowSetBackgroundColour?.(17, 17, 19, 255);
    else rt.WindowSetBackgroundColour?.(247, 247, 248, 255);
  } catch {
    // Native theming is cosmetic.
  }
}
function apply() {
  const root = document.documentElement;
  const t = pref("theme");
  const effective = t === "system" ? (system.matches ? "dark" : "light") : t;
  root.dataset.theme = effective;
  syncNative(t, effective === "dark" ? "dark" : "light");
  root.dataset.density = pref("density");
  root.dataset.reduce = pref("motion");
  root.style.setProperty(
    "--chat-font",
    (fonts[pref("font")] || fonts.malgun) + ",sans-serif",
  );
  root.style.setProperty("--chat-size", sizes[pref("size")] || sizes["15"]);
  revision++;
  window.dispatchEvent(new Event("lm-prefs"));
}
apply();
system.addEventListener("change", apply);
window.addEventListener("storage", apply);
function subscribe(fn: () => void) {
  window.addEventListener("lm-prefs", fn);
  return () => window.removeEventListener("lm-prefs", fn);
}
export function usePrefs() {
  return useSyncExternalStore(subscribe, () => revision);
}
function save(key: Key, value: string) {
  localStorage.setItem(key, value);
  apply();
}
let audio: AudioContext | undefined;
function enableAudio() {
  if (pref("sound") === "no" || pref("scope") === "off") return;
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch {}
}
window.addEventListener("pointerdown", enableAudio);
window.addEventListener("keydown", enableAudio);
export function alertSound() {
  if (pref("sound") !== "yes" || !audio || audio.state !== "running") return;
  const tone = audio.createOscillator(),
    vol = audio.createGain(),
    t = audio.currentTime;
  tone.frequency.value = 720;
  vol.gain.setValueAtTime(0, t);
  vol.gain.linearRampToValueAtTime(0.045, t + 0.012);
  vol.gain.exponentialRampToValueAtTime(0.0001, t + 0.23);
  tone.connect(vol).connect(audio.destination);
  tone.start(t);
  tone.stop(t + 0.24);
}
async function scope(value: string, notice: (s: string) => void) {
  save("scope", value);
  notice("");
  if (value === "off" || desktop) return;
  try {
    if (
      "Notification" in window &&
      (await Notification.requestPermission()) === "granted"
    )
      return;
  } catch {}
  notice("브라우저 알림이 차단되어 배지로 표시합니다.");
}
export function ThemeToggle() {
  usePrefs();
  const dark = document.documentElement.dataset.theme === "dark";
  const name = dark ? "라이트 모드" : "다크 모드";
  return (
    <button
      title={name}
      aria-label={name}
      onClick={() => save("theme", dark ? "light" : "dark")}
    >
      {dark ? <Sun /> : <Moon />}
    </button>
  );
}
export function Preferences({
  open,
  logout,
}: {
  open: () => void;
  logout: () => void;
}) {
  usePrefs();
  const dark = document.documentElement.dataset.theme === "dark",
    alerts = pref("scope") !== "off";
  const [note, warn] = useState("");
  return (
    <>
      <div className="prefs">
        <button
          title={dark ? "라이트 모드" : "다크 모드"}
          onClick={() => save("theme", dark ? "light" : "dark")}
        >
          {dark ? <Sun /> : <Moon />}
        </button>
        <button
          title={alerts ? "알림 끄기" : "알림 켜기"}
          onClick={() => void scope(alerts ? "off" : "all", warn)}
        >
          {alerts ? <Bell /> : <BellOff />}
        </button>
        <button aria-label="설정" title="설정" onClick={open}>
          <Settings />
        </button>
        <button aria-label="로그아웃" title="로그아웃" onClick={logout}>
          <LogOut />
        </button>
      </div>
      {note && <small role="status">{note}</small>}
    </>
  );
}
const categories = ["내 정보", "일반", "화면", "대화 · 알림"];
const yesNo = { yes: "켜기", no: "끄기" };
export function SettingsPanel({
  display,
  me,
  admin,
  rename,
  changePassword,
  address,
  fingerprint,
}: {
  display: string;
  me: string;
  admin: boolean;
  rename: (v: string) => void;
  changePassword: (data: object) => Promise<void>;
  address: string;
  fingerprint: string;
}) {
  usePrefs();
  const self = useProfiles()?.users.get(me);
  const [tab, select] = useState(0),
    [note, tell] = useState(""),
    [problem, fail] = useState(""),
    [native, set] = useState<NativePrefs>(),
    [busy, wait] = useState(false);
  useEffect(() => {
    if (desktop)
      void desktop
        .Preferences()
        .then(set)
        .catch((e) => fail(String(e)));
  }, []);
  function warn(text: string) {
    fail("");
    tell(text);
  }
  async function run(fn: () => Promise<void>) {
    wait(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }
  function nativeSave(close: string, on: boolean) {
    void run(async () => {
      await desktop!.SetPreferences(close, on);
      set(await desktop!.Preferences());
    });
  }
  function option(key: Key, label: string, choices: Record<string, string>) {
    return (
      <Segments
        label={label}
        choices={choices}
        value={pref(key)}
        onChange={(v) => {
          if (key === "scope") void scope(v, warn);
          else save(key, v);
        }}
      />
    );
  }
  return (
    <div className="settingsBody">
      <div className="categories">
        {categories.map((name, i) => {
          const Icon = [UserRound, SlidersHorizontal, Monitor, Bell][i];
          return (
            <button
              key={i}
              aria-pressed={tab === i}
              onClick={() => {
                select(i);
                warn("");
              }}
            >
              <Icon />
              {name}
            </button>
          );
        })}
        {admin && (
          <>
            <div className="adminHeading">-관리자 옵션-</div>
            <button
              aria-pressed={tab === 4}
              onClick={() => {
                select(4);
                warn("");
              }}
            >
              <Users />
              계정 관리
            </button>
            <button
              aria-pressed={tab === 5}
              onClick={() => {
                select(5);
                warn("");
              }}
            >
              <FolderOpen />
              파일 관리자
            </button>
            <button
              aria-pressed={tab === 6}
              onClick={() => {
                select(6);
                warn("");
              }}
            >
              <Webhook />
              인바운드 웹훅
            </button>
          </>
        )}
      </div>
      <section key={tab} className={tab >= 4 ? "adminPage" : "settingsPage"}>
        <div className={tab < 4 ? "stretchBody" : "adminContent"}>
          {tab < 4 && <h3>{categories[tab]}</h3>}
          {admin && tab === 4 && <Accounts me={me} />}
          {admin && tab === 5 && <FileManager />}
          {admin && tab === 6 && <WebhooksAdmin />}
          {tab === 0 && (
            <>
              <PhotoEditor />
              <Form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = fields(new FormData(e.currentTarget));
                  void run(async () => {
                    const result = await request("auth/profile", "PATCH", data);
                    rename(result.display_name);
                    window.dispatchEvent(new Event("lm-profiles"));
                    warn("프로필 정보를 저장했습니다.");
                  });
                }}
              >
                <label>
                  표시 이름
                  <input
                    name="DisplayName"
                    required
                    maxLength={48}
                    defaultValue={display}
                  />
                </label>
                <ProfileFields
                  // Filled once the directory has arrived, so that saving
                  // early can never clear what is stored.
                  key={self ? "ready" : "loading"}
                  email={self?.email}
                  birthday={self?.birthday}
                  group={self?.user_group}
                />
                <div className="formActions">
                  <button className="solid" disabled={busy || !self}>
                    저장
                  </button>
                </div>
              </Form>
              <Form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  void run(() => changePassword(fields(data)));
                }}
              >
                <Password name="Current" label="현재 비밀번호" current />
                <NewPassword />
                <div className="formActions">
                  <button className="solid" disabled={busy}>
                    비밀번호 변경 후 다시 로그인
                  </button>
                </div>
              </Form>
            </>
          )}
          {tab === 1 && (
            <>
              {native && (
                <>
                  <Segments
                    label="창 닫기 동작"
                    choices={{
                      minimize_to_tray: "시스템 트레이로 최소화",
                      quit: "앱 종료",
                    }}
                    value={native.Close}
                    disabled={busy}
                    onChange={(v) => nativeSave(v, native.Startup)}
                  />
                  <Segments
                    label="Windows 시작 시 자동 실행"
                    choices={yesNo}
                    value={native.Startup ? "yes" : "no"}
                    disabled={busy}
                    onChange={(v) => nativeSave(native.Close, v === "yes")}
                  />
                  {native.Warning}
                </>
              )}
              <dl>
                <dt>접속 서버</dt>
                <dd>{address}</dd>
                <dt>인증서 SHA-256</dt>
                <dd>{fingerprint || "서버 지문 정보 없음"}</dd>
                <dt>앱 버전</dt>
                <dd>랜톡 {APP_VERSION}</dd>
              </dl>
            </>
          )}
          {tab === 2 && (
            <>
              {option("theme", "테마", {
                light: "라이트",
                dark: "다크",
                system: "시스템 설정 따름",
              })}
              {option("font", "글꼴", {
                malgun: "맑은 고딕",
                system: "시스템 기본",
                gulim: "굴림",
                dotum: "돋움",
                nanum: "나눔고딕",
                pretendard: "Pretendard",
              })}
              {option("size", "글자 크기", {
                "13": "작게 (12px)",
                "15": "보통 (13px)",
                "16.5": "크게 (16px)",
              })}
              {option("density", "메시지 밀도", {
                normal: "여유롭게",
                compact: "조밀하게",
              })}
              {option("motion", "애니메이션 줄이기", yesNo)}
            </>
          )}
          {tab === 3 && (
            <>
              {option("enter", "전송 단축키", {
                enter: "Enter 전송 / Shift+Enter 줄바꿈",
                ctrl: "Ctrl+Enter 전송 / Enter 줄바꿈",
              })}
              {option("clock", "시간 표기", {
                "12": "12시간제",
                "24": "24시간제",
              })}
              {option("scope", "알림 수신 범위", {
                all: "모든 새 메시지",
                direct: "DM 및 @멘션만",
                off: "끄기",
              })}
              {option("sound", "알림음", yesNo)}
              {!desktop &&
                pref("scope") !== "off" &&
                "Notification" in window &&
                Notification.permission !== "granted" && (
                  <button
                    className="outline"
                    onClick={() => void scope(pref("scope"), warn)}
                  >
                    브라우저 알림 허용
                  </button>
                )}
            </>
          )}
        </div>
        {(note || problem) && (
          <p
            className={"settingsNote" + (problem ? " warning" : "")}
            role={problem ? "alert" : "status"}
          >
            {problem || note}
          </p>
        )}
      </section>
    </div>
  );
}
const labels: Record<string, string> = {
  online: "온라인",
  busy: "바쁨",
  away: "부재중",
  offline: "오프라인",
};
export function Dot({ state = "offline" }: { state?: string }) {
  return (
    <i
      aria-hidden="true"
      title={labels[state]}
      className={"presence " + state}
    />
  );
}
export function Status({
  state = "online",
  offline,
  report,
}: {
  state?: string;
  offline: boolean;
  report: (e: unknown) => void;
}) {
  const [open, show] = useState(false);
  return (
    <div
      className="myStatus"
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          show(false);
          e.currentTarget.querySelector("button")?.focus();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) show(false);
      }}
    >
      <button
        className="connection"
        disabled={offline}
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        <Dot state={offline ? "offline" : state} />
        {offline ? "다시 연결하는 중" : labels[state]}{" "}
        {!offline && <span aria-hidden="true">▾</span>}
      </button>
      {open && !offline && (
        <div>
          {Object.entries(labels).map(([status, name]) => (
            <button
              key={status}
              onClick={() => {
                show(false);
                void request("users/me/status", "PATCH", { status }).catch(
                  report,
                );
              }}
            >
              <Dot state={status} />
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
