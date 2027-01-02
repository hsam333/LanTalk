import React, { useId, useState } from "react";
import { ChevronDown, ChevronRight, HelpCircle } from "lucide-react";
import "./toolHelp.css";

// What each tool of the 도구 menu is for and how to begin, by its id there.
const helps = {
  workhub: {
    summary: "공지, 리마인더, 할 일, 절차서, 일정, 회의, 예약 메시지를 한 화면에 모아 보여 줍니다.",
    tips: [
      "위의 분류와 검색으로 필요한 항목만 볼 수 있습니다.",
      "항목을 누르면 원래 메시지, 공지, 회의록 등이 열립니다.",
      "목록이 오래되어 보이면 오른쪽 위 새로고침을 누르세요.",
    ],
  },
  meetings: {
    summary: "회의 안건, 결정 사항, 후속 업무를 한곳에 남기는 회의록입니다.",
    tips: [
      "회의록을 저장하면 후속 업무를 추가하고 업무 보드에 등록할 수 있습니다.",
      "회의 타이머로 진행 시간을 잴 수 있습니다.",
      "완성한 회의록은 채널에 공유하거나 DOCX로 저장하고 인쇄할 수 있습니다.",
    ],
  },
  runbooks: {
    summary: "점검, 배포처럼 반복하는 절차를 단계별로 실행하고 결과와 증빙을 남깁니다.",
    tips: [
      "먼저 절차 템플릿을 만들고, 그 템플릿으로 실행을 시작하세요.",
      "단계마다 결과를 적고 캡처나 파일을 증빙으로 올립니다. 로그 파일은 바로 열어 볼 수 있습니다.",
      "실행 중에 템플릿을 고쳐도 이미 시작한 절차서의 단계는 바뀌지 않습니다.",
    ],
  },
  notices: {
    summary: "전체 또는 채널에 알릴 내용을 올리고 누가 확인했는지 봅니다.",
    tips: [
      "공지를 열어 ‘확인했습니다’를 누르면 확인 명단에 표시됩니다.",
      "‘미확인만’을 누르면 아직 확인하지 않은 공지만 남습니다.",
      "전체 공지는 관리자만 쓸 수 있습니다.",
    ],
  },
  tasks: {
    summary: "개인 할 일과 채널의 업무를 진행 상태별로 관리합니다.",
    tips: [
      "‘할 일 추가’에서 담당자, 마감일, 우선순위를 정합니다.",
      "카드 아래의 상태 단추를 누르면 그 칸으로 옮겨집니다.",
      "마감일이 있는 할 일은 팀 일정에도 표시됩니다.",
    ],
  },
  vault: {
    summary: "메모, 체크리스트, 파일, 북마크를 나만 보도록 모아 둡니다.",
    tips: [
      "메모에 ``` 로 감싼 코드를 넣으면 색이 들어가고 복사할 수 있습니다.",
      "파일은 ‘파일 보관함’에 올려 두고 필요할 때 내려받으세요.",
      "대화의 메시지, 파일, 위키 문서를 북마크하면 ‘북마크’에 모입니다.",
    ],
  },
  reconcile: {
    summary: "두 표를 키 열로 맞춰 보고 변경, 누락, 추가, 중복된 행을 찾습니다.",
    tips: [
      "엑셀 표를 제목 행까지 복사(Ctrl+C)한 뒤 ‘엑셀 표 붙여넣기’를 누르고 Ctrl+V로 넣으세요. CSV로 저장할 필요가 없습니다.",
      "CSV, TSV, TXT 파일은 선택하거나 칸에 끌어 놓으세요. 한쪽은 파일, 한쪽은 엑셀 표여도 비교됩니다.",
      "사번처럼 행을 구별하는 열을 키로 고르고 ‘비교 실행’을 누르세요. 결과는 CSV로 저장할 수 있습니다.",
    ],
  },
  whiteboard: {
    summary: "펜, 도형, 글자로 자유롭게 그려 설명하는 보드입니다.",
    tips: [
      "‘채널’로 저장하면 그 채널 참여자가 함께 볼 수 있습니다.",
      "캡처한 이미지를 Ctrl+V로 붙여넣으면 배경이 됩니다.",
      "저장한 보드는 ‘채팅에 보내기’로 대화에 올릴 수 있습니다.",
    ],
  },
  diagram: {
    summary: "순서도, 마인드맵, ERD를 도형과 연결선으로 만듭니다.",
    tips: [
      "도형을 추가한 뒤 ‘연결’을 누르고 두 도형을 차례로 누르면 선이 이어집니다.",
      "마인드맵에서는 Tab으로 하위 주제, Enter로 같은 단계 주제를 추가합니다.",
      "‘자동 정렬’로 배치를 정리하고 PNG나 JSON으로 저장하세요.",
    ],
  },
  diff: {
    summary: "두 글을 나란히 놓고 바뀐 줄과 단어를 찾습니다.",
    tips: [
      "양쪽에 붙여넣거나 2MB 이하 텍스트 파일을 끌어 놓으세요.",
      "공백·대소문자 무시, 변경만 보기로 필요한 차이만 남길 수 있습니다.",
      "색이 맞지 않으면 언어를 직접 고르거나 ‘없음’을 선택하세요.",
    ],
  },
  json: {
    summary: "JSON과 XML을 읽기 좋게 정리하고 문법 오류를 찾습니다.",
    tips: [
      "내용을 붙여넣고 형식을 고른 뒤 ‘정리(포맷)’을 누르세요. 한 줄로 줄이거나 문법만 검사할 수도 있습니다.",
      "오류가 있으면 무엇이 잘못되었는지 아래에 표시됩니다.",
    ],
  },
  regex: {
    summary: "정규식이 어떤 글자와 일치하는지 바로 확인합니다.",
    tips: [
      "패턴과 대상 텍스트를 입력하면 일치한 부분이 표시됩니다.",
      "i는 대소문자 무시, m은 줄마다 ^와 $ 적용, s는 .에 줄바꿈 포함, u는 유니코드입니다.",
    ],
  },
  encode: {
    summary: "Base64와 URL 인코딩을 변환하고 SHA-256 해시를 구합니다.",
    tips: [
      "글을 입력하고 원하는 변환 단추를 누르면 아래에 결과가 나옵니다.",
      "해시는 내용이 같은지 확인하는 값이며 원래 글로 되돌릴 수 없습니다.",
    ],
  },
  count: {
    summary: "글자 수, 공백을 뺀 글자 수, UTF-8 바이트, 줄과 단어 수를 셉니다.",
    tips: [
      "글자나 바이트 제한이 있는 입력란에 넣기 전에 확인할 때 쓰세요.",
      "한글은 UTF-8에서 대개 한 글자가 3바이트입니다.",
    ],
  },
  qr: {
    summary: "주소나 짧은 글을 QR 코드 그림으로 만듭니다.",
    tips: [
      "내용을 입력하면 바로 그려지고 ‘PNG 저장’으로 내려받습니다.",
      "213바이트(한글 약 70자)까지 넣을 수 있습니다.",
    ],
  },
  timer: {
    summary: "정한 시간이 지나면 소리로 알려 주는 타이머입니다.",
    tips: [
      "시간 단추를 누르거나 분을 직접 입력한 뒤 ‘시작’을 누르세요.",
      "이 창의 다른 도구를 쓰는 동안에도 계속 갑니다. 창을 닫으면 멈춥니다.",
    ],
  },
};
export type ToolId = keyof typeof helps;

// Closed, it is one small button and says nothing else. Give it the tool as
// its key where one window shows several, so that each begins closed.
export function ToolHelp({ tool }: { tool: ToolId }) {
  const [open, show] = useState(false);
  const id = useId();
  const { summary, tips } = helps[tool];
  return (
    <div className="toolHelp">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => show(!open)}
      >
        <HelpCircle aria-hidden="true" />
        사용법
        {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
      </button>
      {open && (
        <div id={id} role="note" aria-label="사용법">
          <p>{summary}</p>
          <ul>
            {tips.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
