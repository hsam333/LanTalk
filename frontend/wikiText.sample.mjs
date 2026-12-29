// Shared input of the read view tests.
export const id = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
export const files = [
  { id: id(1), name: "a.png", size: 9, preview: true, width: 640, height: 480 },
  { id: id(2), name: "b.pdf", size: 9, preview: false },
  { id: id(3), name: "c.png", size: 9, preview: true, deleted: true },
];

export const showcase = `# 문서 제목

본문 [빨강]{lt color=red} [노랑 배경]{lt bg=yellow} [밑줄]{lt u} **굵게** *기울임* ~~취소~~ \`코드\`
x[2]{lt sup}, H[2]{lt sub}O, ["나"]{lt b}라고 [[방화벽|정책]] [[없는 문서]] [주소](https://example.com/page)

[muted]{lt color=muted} [teal]{lt color=teal} [blue]{lt color=blue} [amber]{lt color=amber} [green]{lt color=green} [purple]{lt color=purple}
[yellow]{lt bg=yellow} [mint]{lt bg=mint} [blue]{lt bg=blue} [red]{lt bg=red} [purple]{lt bg=purple} [gray]{lt bg=gray}

:::lt-note info
안내 상자 **굵게**

- 항목
:::

:::lt-note warn
주의: 백업 후 진행
:::

:::lt-note ok
확인했습니다.
:::

:::lt-note err
경고입니다.
:::

:::lt-toggle 상세 로그 보기
\`\`\`
line 1
\`\`\`
:::

:::lt-align center
가운데 정렬
:::

{lt-table cols=160,120,200 rows=2:64 bg=2.1:yellow,3.3:teal align=2:center valign=2.2:middle headercol=1}
| 구분 | {<} | 비고 |
| --- | --- | --- |
| 서버 | 정상 | 줄1{br}줄2 |
| {^} | 점검 | [[방화벽\\|정책]] |

![도면 1](lantalk-file://${id(1)}){lt w=50 align=center}

- [x] 완료
- [ ] 예정

| 일반 | 표 |
| --- | ---: |
| 1 | 2 |
`;

const bad = "https://evil.example";
export const attack = `<script>window.pwned = 1</script>

<img src="${bad}/raw.png" onerror="window.pwned = 1">

<iframe src="${bad}/frame"></iframe>
<style>@import "${bad}/a.css"; body { background: url(${bad}/b.png) }</style>
<svg onload="window.pwned = 1"><image href="${bad}/s.png" /></svg>

글 <b onclick="window.pwned = 1">굵게</b> <a href="${bad}">링크</a>

![원격](${bad}/a.png) ![참조][x] ![자료](data:image/svg+xml,<svg/onload=window.pwned=1>)
[열기](javascript:window.pwned=1) [열기](${bad} "제목") <${bad}/auto> ${bad}/bare
[파일](lantalk-file://${id(1)}) [파일](file:///c:/windows/win.ini)

[<img src=${bad}/m.png onerror=window.pwned=1>]{lt color=red}
[[<img src=${bad}/w.png onerror=window.pwned=1>]]
[![표시](${bad}/n.png)]{lt b}

:::lt-toggle <img src=${bad}/t.png onerror=window.pwned=1>
<img src="${bad}/u.png" onerror="window.pwned = 1">
:::

:::lt-note info
<object data="${bad}/o"></object> ![원격](${bad}/c.png)
:::

{lt-table cols=100,100}
| <img src=${bad}/h.png onerror=window.pwned=1> | ![원격](${bad}/d.png) |
| --- | --- |
| [x](javascript:window.pwned=1){br}<${bad}> | \`<img src=${bad}/e.png>\` |

![<img src=${bad}/f.png onerror=window.pwned=1>](lantalk-file://${id(1)})
![x" onerror="window.pwned=1](lantalk-file://${id(1)})
![x" onerror="window.pwned=1](lantalk-file://${id(2)})

각주[^1]

[^1]: <img src=${bad}/g.png onerror=window.pwned=1> ![원격](${bad}/i.png)

[x]: ${bad}/ref.png

\`\`\`html"onload="window.pwned=1
<script>window.pwned = 1</script>
\`\`\`
`;
