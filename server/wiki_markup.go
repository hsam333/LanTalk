package main

// The extended syntax uses Goldmark's CommonMark block/inline parsing so code,
// escaped text and HTML literals never become application directives.
import (
	"fmt"
	"html"
	"sort"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/yuin/goldmark"
	ma "github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	ta "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

const (
	wikiBodyLimit = 200000
	ltImageLimit  = 8 << 20
	ltMaxDim      = 8192
	ltMaxPixels   = 12000000
	ltMaxCols     = 128
	ltMaxCells    = 10000
)

type ltFileRef struct {
	id, caption                string
	start, end, idStart, idEnd int
	image                      bool
}
type ltDocument struct {
	search string
	links  []string
	files  []ltFileRef
}

func ltOneOf(value, choices string) bool {
	return value != "" && strings.Contains(" "+choices+" ", " "+value+" ") && !strings.ContainsAny(value, " \t\r\n")
}
func ltUUID(id string) bool {
	u, err := uuid.Parse(id)
	return err == nil && u.String() == id
}
func ltError(source string, pos int, issue string) error {
	return problem{400, fmt.Sprintf("본문 %d행: %s", 1+strings.Count(source[:max(0, min(pos, len(source)))], "\n"), issue)}
}
func ltDecoded(s string) string {
	// Decode escapes and character references in a single pass. In particular,
	// an escaped ampersand or the result of an entity is never decoded again.
	var out strings.Builder
	for i := 0; i < len(s); {
		if s[i] == '\\' && i+1 < len(s) && util.IsPunct(s[i+1]) {
			out.WriteByte(s[i+1])
			i += 2
			continue
		}
		if s[i] == '&' {
			// CommonMark references require a semicolon; the longest HTML5
			// entity name fits in this bounded window.
			for j := i + 1; j < min(len(s), i+34); j++ {
				c := s[j]
				if c == ';' {
					name := s[i+1 : j]
					decoded := ""
					if entity, ok := util.LookUpHTML5EntityByName(name); ok {
						decoded = string(entity.Characters)
					} else if strings.HasPrefix(name, "#") {
						digits, base, limit := name[1:], 10, 7
						if strings.HasPrefix(digits, "x") || strings.HasPrefix(digits, "X") {
							digits, base, limit = digits[1:], 16, 6
						}
						if len(digits) > 0 && len(digits) <= limit {
							if _, err := strconv.ParseUint(digits, base, 32); err == nil {
								decoded = html.UnescapeString(s[i : j+1])
							}
						}
					}
					if decoded != "" {
						out.WriteString(decoded)
						i = j + 1
						goto next
					}
					break
				}
				if !util.IsAlphaNumeric(c) && !(j == i+1 && c == '#') {
					break
				}
			}
		}
		out.WriteByte(s[i])
		i++
	next:
	}
	return out.String()
}
func ltAttrs(s string, rules map[string]string) (map[string]string, bool) {
	out := map[string]string{}
	for _, field := range strings.Fields(s) {
		k, v, has := strings.Cut(field, "=")
		allowed, ok := rules[k]
		if _, dup := out[k]; !ok || dup || (allowed == "") != !has || has && !ltOneOf(v, allowed) {
			return nil, false
		}
		out[k] = v
	}
	return out, true
}

var ltMarks = map[string]string{
	"color": "default muted teal blue red amber green purple",
	"bg":    "yellow mint blue red purple gray", "u": "", "b": "", "sub": "", "sup": "",
}
var ltImageAttrs = map[string]string{"w": "25 50 75 100", "align": "left center right"}

type ltInline struct {
	ma.BaseInline
	kind, label, issue string
	at                 int
	cell               bool
	file               ltFileRef
	attrs              map[string]string
}

var kindLTInline = ma.NewNodeKind("LTInline")

func (n *ltInline) Kind() ma.NodeKind             { return kindLTInline }
func (n *ltInline) Dump(source []byte, level int) { ma.DumpHelper(n, source, level, nil, nil) }

type ltInlineParser struct{}

func (ltInlineParser) Trigger() []byte { return []byte{'[', '!', '{'} }

// Locate bracket pairs once per parse. This keeps adversarial runs of unmatched
// brackets linear, and preserves exact source offsets (also in table cells).
var ltBracketsKey = parser.NewContextKey()
var ltCellContextKey = parser.NewContextKey()

func ltBrackets(source []byte) map[int]int {
	out := map[int]int{}
	stack := []int{}
	// Pre-index matching backtick runs per line; skip code spans when matching
	// brackets in extension labels (including unbalanced literal brackets).
	nextTick := map[int]int{}
	lastTick := map[int]int{}
	for i := 0; i < len(source); {
		if source[i] == '\n' || source[i] == '\r' {
			clear(lastTick)
			i++
			continue
		}
		if source[i] != 96 {
			i++
			continue
		}
		j := i + 1
		for j < len(source) && source[j] == 96 {
			j++
		}
		if prev, ok := lastTick[j-i]; ok {
			nextTick[prev] = j
		}
		lastTick[j-i] = i
		i = j
	}
	for i := 0; i < len(source); i++ {
		switch source[i] {
		case '\n', '\r':
			stack = stack[:0]
		case '\\':
			if i+1 < len(source) && util.IsPunct(source[i+1]) {
				i++
			}
		case 96:
			if end, ok := nextTick[i]; ok {
				i = end - 1
			}
		case '[':
			stack = append(stack, i)
		case ']':
			if len(stack) > 0 {
				out[stack[len(stack)-1]] = i
				stack = stack[:len(stack)-1]
			}
		}
	}
	return out
}
func ltInCell(n ma.Node) bool {
	for ; n != nil; n = n.Parent() {
		if n.Kind() == ta.KindTableCell {
			return true
		}
	}
	return false
}
func ltEscapedBang(src []byte, start int) bool {
	if start < 2 || src[start-1] != '!' {
		return false
	}
	i := start - 2
	for i >= 0 && src[i] == '\\' {
		i--
	}
	return (start-2-i)%2 == 1
}
func (ltInlineParser) Parse(parent ma.Node, reader text.Reader, pc parser.Context) ma.Node {
	line, seg := reader.PeekLine()
	if len(line) == 0 || seg.Padding != 0 {
		return nil
	}
	s := strings.TrimRight(string(line), "\r\n")
	if s == "" {
		return nil
	}
	start := seg.Start
	inCell := ltInCell(parent) || pc.Get(ltCellContextKey) == true
	if s[0] == '{' {
		if strings.HasPrefix(s, "{br}") && inCell {
			reader.Advance(4)
			return &ltInline{kind: "break"}
		}
		return nil
	}
	offset := 0
	if s[0] == '!' {
		if !strings.HasPrefix(s, "![") {
			return nil
		}
		offset = 1
	}
	pairs := pc.ComputeIfAbsent(ltBracketsKey, func() interface{} { return ltBrackets(reader.Source()) }).(map[int]int)
	closeAt, ok := pairs[start+offset]
	end := closeAt - start
	if !ok || end <= offset || end >= len(s) {
		return nil
	}
	label := s[offset+1 : end]
	after := s[end+1:]
	node := &ltInline{at: start, cell: inCell}
	consume := end + 1
	const prefix = "(lantalk-file://"
	reserved := false
	if strings.HasPrefix(after, "(") {
		dest := strings.TrimLeft(after[1:], " \t<")
		const scheme = "lantalk-file:"
		reserved = len(dest) >= len(scheme) && strings.EqualFold(dest[:len(scheme)], scheme)
	}
	// Preserve explicitly escaped image examples as literals, rather than
	// interpreting the remainder as a download link (including malformed examples).
	if reserved && offset == 0 && ltEscapedBang(reader.Source(), start) {
		n := strings.IndexByte(after, ')')
		if n < 0 {
			n = len(after) - 1
		}
		consume += n + 1
		reader.Advance(consume)
		return &ltInline{kind: "literal", label: ltDecoded(s[:consume])}
	}
	if strings.HasPrefix(after, prefix) {
		rest := after[len(prefix):]
		destEnd := strings.IndexByte(rest, ')')
		if destEnd < 0 {
			node.issue = "본문 파일 참조를 닫아야 합니다."
			reader.Advance(len(s))
			return node
		}
		id := rest[:destEnd]
		node.kind = "file"
		node.label = ltDecoded(label)
		idStart := start + consume + len(prefix)
		consume += len(prefix) + destEnd + 1
		if !ltUUID(id) {
			node.issue = "본문 파일 ID 형식이 올바르지 않습니다."
		}
		if attrs := s[consume:]; ltAttrStart(attrs) {
			n, parsed, ok := ltReadAttrs(attrs, ltImageAttrs)
			node.attrs = parsed
			if offset == 0 || !ok {
				node.issue = "본문 파일 속성이 올바르지 않습니다."
			}
			consume += n
		}
		node.file = ltFileRef{id: id, caption: node.label, start: start, end: start + consume, idStart: idStart, idEnd: idStart + len(id), image: offset == 1}
	} else if reserved {
		// Reserved destinations must use the exact canonical syntax, even
		// when an unfinished/angle-bracket form isn't a CommonMark link.
		node.issue = "본문 파일 참조 형식이 올바르지 않습니다."
		reader.Advance(len(s))
		return node
	} else if offset == 1 {
		return nil
	} else if strings.HasPrefix(s, "[[") && strings.HasSuffix(label, "]") && len(label) > 2 && !strings.ContainsAny(label[1:len(label)-1], "[]") {
		title := label[1 : len(label)-1]
		if inCell {
			title = strings.ReplaceAll(title, "\\|", "|")
		}
		title = wikiText(title)
		if title == "" || len([]rune(title)) > 400 {
			return nil
		}
		node.kind, node.label = "link", title
	} else if ltAttrStart(after) {
		node.kind, node.label = "mark", label
		n, parsed, ok := ltReadAttrs(after, ltMarks)
		node.attrs = parsed
		if !ok {
			node.issue = "글자 서식 속성이 올바르지 않습니다."
		}
		consume += n
	} else {
		return nil
	}
	reader.Advance(consume)
	return node
}
func ltAttrStart(s string) bool {
	return s == "{lt" || strings.HasPrefix(s, "{lt ") || strings.HasPrefix(s, "{lt\t") || strings.HasPrefix(s, "{lt}")
}
func ltReadAttrs(s string, rules map[string]string) (int, map[string]string, bool) {
	end := strings.IndexByte(s, '}')
	if end < 0 {
		return len(s), nil, false
	}
	attrs, ok := ltAttrs(s[3:end], rules)
	return end + 1, attrs, ok && len(attrs) > 0
}

type ltMarker struct {
	ma.BaseBlock
	marker, args string
	at, end      int
}

var kindLTMarker = ma.NewNodeKind("LTMarker")

func (n *ltMarker) Kind() ma.NodeKind             { return kindLTMarker }
func (n *ltMarker) Dump(source []byte, level int) { ma.DumpHelper(n, source, level, nil, nil) }

type ltBlockParser struct{}

func (ltBlockParser) Trigger() []byte { return []byte{':', '{'} }

type ltSourceRange struct{ start, end int }

var ltCodeRangesKey = parser.NewContextKey()
var ltCommonMarkdown = goldmark.New()

// Code spans can cross newlines within a CommonMark paragraph. Observe their
// source ranges before adding block interrupts, so a marker on a subsequent
// code-span line stays literal. Fenced/indented blocks are already handled by
// Goldmark's block parser.
func ltCodeRanges(source string) []ltSourceRange {
	if !strings.Contains(source, "\n") || !strings.ContainsRune(source, 96) || !strings.Contains(source, ":::") && !strings.Contains(source, "{lt-table") {
		return nil
	}
	src := []byte(source)
	root := ltCommonMarkdown.Parser().Parse(text.NewReader(src))
	var ranges []ltSourceRange
	_ = ma.Walk(root, func(n ma.Node, enter bool) (ma.WalkStatus, error) {
		if !enter || n.Kind() != ma.KindCodeSpan {
			return ma.WalkContinue, nil
		}
		start, end := len(src), 0
		for child := n.FirstChild(); child != nil; child = child.NextSibling() {
			if v, ok := child.(*ma.Text); ok {
				start = min(start, v.Segment.Start)
				end = max(end, v.Segment.Stop)
			}
		}
		if start >= end {
			return ma.WalkSkipChildren, nil
		}
		// Goldmark trims a leading newline from the first text segment
		// when the opener is at EOL. Look back over that newline to find
		// the actual opener line, even if the remaining span is one line.
		opener := start
		if opener > 0 && source[opener-1] == '\n' {
			opener--
		}
		lineStart := strings.LastIndex(source[:opener], "\n") + 1
		prefix := strings.TrimSpace(source[lineStart:opener])
		// An extension header is metadata, not the start of a Markdown span.
		if !strings.HasPrefix(prefix, ":::lt-") && !strings.HasPrefix(prefix, "{lt-table") {
			ranges = append(ranges, ltSourceRange{start, end})
		}
		return ma.WalkSkipChildren, nil
	})
	return ranges
}
func (ltBlockParser) Open(parent ma.Node, reader text.Reader, pc parser.Context) (ma.Node, parser.State) {
	line, seg := reader.PeekLine()
	if ranges, ok := pc.Get(ltCodeRangesKey).([]ltSourceRange); ok {
		i := sort.Search(len(ranges), func(i int) bool { return ranges[i].end > seg.Start })
		if i < len(ranges) && ranges[i].start <= seg.Start {
			return nil, parser.NoChildren
		}
	}
	raw := strings.TrimSpace(string(line))
	kind, args := raw, ""
	if i := strings.IndexAny(raw, " \t"); i >= 0 {
		kind, args = raw[:i], strings.TrimSpace(raw[i:])
	}
	switch kind {
	case ":::lt-note", ":::lt-toggle", ":::lt-align", ":::", "{lt-table", "{lt-table}":
	default:
		return nil, parser.NoChildren
	}
	if kind == ":::" && args != "" {
		return nil, parser.NoChildren
	}
	reader.AdvanceToEOL()
	return &ltMarker{marker: kind, args: args, at: seg.Start, end: seg.Stop}, parser.NoChildren
}
func (ltBlockParser) Continue(ma.Node, text.Reader, parser.Context) parser.State { return parser.Close }
func (ltBlockParser) Close(ma.Node, text.Reader, parser.Context)                 {}
func (ltBlockParser) CanInterruptParagraph() bool                                { return true }
func (ltBlockParser) CanAcceptIndentedLine() bool                                { return false }

// Bound table expansion BEFORE Goldmark pads short cells to the delimiter width.
var ltTableErrorKey = parser.NewContextKey()

type ltTableTransformer struct{}

func (ltTableTransformer) Transform(n *ma.Paragraph, r text.Reader, pc parser.Context) {
	lines := n.Lines()
	for i := 1; i < lines.Len(); i++ {
		seg := lines.At(i)
		s := strings.TrimSpace(string(seg.Value(r.Source())))
		s = strings.TrimSuffix(strings.TrimPrefix(s, "|"), "|")
		cols := strings.Split(s, "|")
		valid := true
		for _, col := range cols {
			col = strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(col), ":"), ":")
			if col == "" || strings.Trim(col, "-") != "" {
				valid = false
				break
			}
		}
		if !valid {
			continue
		}
		if len(cols) > ltMaxCols || (lines.Len()-i)*len(cols) > ltMaxCells {
			pc.Set(ltTableErrorKey, lines.At(i).Start+1)
			return
		}
		break
	}
	extension.NewTableParagraphTransformer().Transform(n, r, pc)
}

var ltMarkdown = goldmark.New(
	goldmark.WithExtensions(extension.Strikethrough, extension.Linkify, extension.TaskList),
	goldmark.WithParserOptions(
		parser.WithBlockParsers(util.Prioritized(ltBlockParser{}, 850)),
		parser.WithInlineParsers(util.Prioritized(ltInlineParser{}, 150)),
		parser.WithParagraphTransformers(util.Prioritized(ltTableTransformer{}, 200)),
		parser.WithASTTransformers(util.Prioritized(extension.NewTableASTTransformer(), 0)),
	),
)

type ltCoord struct{ r, c int }

func ltInt(s string, lo, hi int) (int, bool) {
	n, err := strconv.Atoi(s)
	return n, err == nil && n >= lo && n <= hi && strconv.Itoa(n) == s
}
func ltTableAttrs(raw string, rows, cols int) bool {
	if !strings.HasSuffix(raw, "}") {
		return false
	}
	seen := map[string]bool{}
	for _, field := range strings.Fields(strings.TrimSuffix(raw, "}")) {
		k, v, ok := strings.Cut(field, "=")
		if !ok || v == "" || seen[k] {
			return false
		}
		seen[k] = true
		switch k {
		case "cols":
			items := strings.Split(v, ",")
			if len(items) != cols {
				return false
			}
			for _, s := range items {
				if _, ok := ltInt(s, 40, 2000); !ok {
					return false
				}
			}
		case "headercol":
			if v != "1" {
				return false
			}
		case "rows", "bg", "align", "valign":
			coords := map[ltCoord]bool{}
			for _, item := range strings.Split(v, ",") {
				key, value, ok := strings.Cut(item, ":")
				if !ok {
					return false
				}
				var point ltCoord
				switch k {
				case "rows":
					point.r, ok = ltInt(key, 1, rows)
					if _, valid := ltInt(value, 24, 2000); !valid {
						return false
					}
				case "align":
					point.c, ok = ltInt(key, 1, cols)
					if !ltOneOf(value, "left center right") {
						return false
					}
				default:
					r, c, found := strings.Cut(key, ".")
					var rOK, cOK bool
					point.r, rOK = ltInt(r, 1, rows)
					point.c, cOK = ltInt(c, 1, cols)
					ok = found && rOK && cOK
					if k == "bg" && !ltOneOf(value, "teal yellow red blue gray") || k == "valign" && !ltOneOf(value, "top middle bottom") {
						return false
					}
				}
				if !ok || coords[point] {
					return false
				}
				coords[point] = true
			}
		default:
			return false
		}
	}
	return len(seen) > 0
}
func ltCellRaw(cell ma.Node, src []byte) string {
	if cell.Lines().Len() != 1 {
		return ""
	}
	seg := cell.Lines().At(0)
	return strings.TrimSpace(string(seg.Value(src)))
}
func ltCheckTable(table *ta.Table, src []byte) (map[ma.Node]bool, error) {
	rows, cols := table.ChildCount(), len(table.Alignments)
	pos := 0
	if row := table.FirstChild(); row != nil {
		if cell := row.FirstChild(); cell != nil && cell.Lines().Len() > 0 {
			pos = cell.Lines().At(0).Start
		}
	}
	if cols == 0 || cols > ltMaxCols || rows*cols > ltMaxCells {
		return nil, ltError(string(src), pos, "표 크기 한도 초과")
	}
	if m, ok := table.PreviousSibling().(*ltMarker); ok && m.marker == "{lt-table" {
		if !ltTableAttrs(m.args, rows, cols) {
			return nil, ltError(string(src), m.at, "표 속성이 올바르지 않습니다.")
		}
		if pos > m.end && strings.Contains(string(src[m.end:pos]), "\n") {
			return nil, ltError(string(src), m.at, "표 속성 바로 다음에 표가 필요합니다.")
		}
	}
	covered := map[ma.Node]bool{}
	anchors := make([]ltCoord, rows*cols)
	type rect struct {
		end   ltCoord
		count int
	}
	rects := map[ltCoord]rect{}
	r := 0
	for row := table.FirstChild(); row != nil; row = row.NextSibling() {
		c := 0
		for cell := row.FirstChild(); cell != nil; cell = cell.NextSibling() {
			if c >= cols {
				return nil, ltError(string(src), pos, "표 열 개수가 올바르지 않습니다.")
			}
			point := ltCoord{r, c}
			anchor := point
			switch ltCellRaw(cell, src) {
			case "{<}":
				if c == 0 {
					return nil, ltError(string(src), pos, "왼쪽 병합 대상이 없습니다.")
				}
				anchor = anchors[r*cols+c-1]
				covered[cell] = true
			case "{^}":
				if r < 2 {
					return nil, ltError(string(src), pos, "헤더를 넘는 세로 병합은 허용되지 않습니다.")
				}
				anchor = anchors[(r-1)*cols+c]
				covered[cell] = true
			}
			anchors[r*cols+c] = anchor
			box := rects[anchor]
			box.end = ltCoord{max(box.end.r, r), max(box.end.c, c)}
			box.count++
			rects[anchor] = box
			c++
		}
		if c != cols {
			return nil, ltError(string(src), pos, "표 열 개수가 올바르지 않습니다.")
		}
		r++
	}
	for anchor, box := range rects {
		if (box.end.r-anchor.r+1)*(box.end.c-anchor.c+1) != box.count {
			return nil, ltError(string(src), pos, "병합 셀은 직사각형이어야 합니다.")
		}
	}
	return covered, nil
}

func parseLT(source string, format int) (ltDocument, error) {
	if len(source) > wikiBodyLimit {
		return ltDocument{}, invalid
	}
	if format == 0 {
		return ltDocument{search: source}, nil
	}
	if format != 1 {
		return ltDocument{}, invalid
	}
	return parseLTDepth(source, 0, false)
}
func parseLTDepth(source string, depth int, cell bool) (ltDocument, error) {
	if depth > 16 {
		return ltDocument{}, ltError(source, 0, "중첩 서식 한도 초과")
	}
	src := []byte(source)
	pc := parser.NewContext()
	if ranges := ltCodeRanges(source); len(ranges) > 0 {
		pc.Set(ltCodeRangesKey, ranges)
	}
	if cell {
		pc.Set(ltCellContextKey, true)
	}
	root := ltMarkdown.Parser().Parse(text.NewReader(src), parser.WithContext(pc))
	if v := pc.Get(ltTableErrorKey); v != nil {
		return ltDocument{}, ltError(source, v.(int)-1, "표 크기 한도 초과")
	}
	out := ltDocument{}
	var visible strings.Builder
	links := map[string]bool{}
	covered := map[ma.Node]bool{}
	var open *ltMarker
	err := ma.Walk(root, func(n ma.Node, enter bool) (ma.WalkStatus, error) {
		if !enter {
			switch n.Type() {
			case ma.TypeBlock:
				visible.WriteByte(' ')
			}
			return ma.WalkContinue, nil
		}
		if covered[n] {
			return ma.WalkSkipChildren, nil
		}
		switch v := n.(type) {
		case *ltMarker:
			switch v.marker {
			case "{lt-table", "{lt-table}":
				if _, ok := v.NextSibling().(*ta.Table); !ok || v.marker == "{lt-table}" {
					return ma.WalkStop, ltError(source, v.at, "표 속성 바로 다음에 표가 필요합니다.")
				}
			case ":::":
				if open == nil {
					visible.WriteString(":::")
				} else {
					if open.Parent() != v.Parent() {
						return ma.WalkStop, ltError(source, v.at, "블록 경계가 올바르지 않습니다.")
					}
					open = nil
				}
			default:
				if open != nil {
					return ma.WalkStop, ltError(source, v.at, "블록 중첩은 허용되지 않습니다.")
				}
				args := strings.TrimSpace(v.args)
				if v.marker == ":::lt-note" && !ltOneOf(args, "info warn ok err") || v.marker == ":::lt-align" && !ltOneOf(args, "left center right") || v.marker == ":::lt-toggle" && args == "" {
					return ma.WalkStop, ltError(source, v.at, "블록 속성이 올바르지 않습니다.")
				}
				open = v
				if v.marker == ":::lt-toggle" {
					visible.WriteString(ltDecoded(args))
					visible.WriteByte(' ')
				}
			}
		case *ta.Table:
			c, err := ltCheckTable(v, src)
			if err != nil {
				return ma.WalkStop, err
			}
			for cell := range c {
				covered[cell] = true
			}
		case *ltInline:
			if v.issue != "" {
				return ma.WalkStop, ltError(source, v.at, v.issue)
			}
			switch v.kind {
			case "file":
				out.files = append(out.files, v.file)
				visible.WriteString(v.label)
			case "literal":
				visible.WriteString(v.label)
			case "link":
				links[v.label] = true
				visible.WriteString(v.label)
			case "break":
				visible.WriteByte(' ')
			case "mark":
				// Force inline context: labels beginning with "1. ", "# ",
				// etc. must not be interpreted as document-level blocks.
				const inlinePrefix = "x "
				inner, err := parseLTDepth(inlinePrefix+v.label, depth+1, v.cell)
				if err != nil {
					return ma.WalkStop, ltError(source, v.at, err.Error())
				}
				if strings.TrimLeft(v.label, " \t") != v.label {
					visible.WriteByte(' ')
				}
				visible.WriteString(strings.TrimSpace(strings.TrimPrefix(inner.search, "x")))
				if strings.TrimRight(v.label, " \t") != v.label {
					visible.WriteByte(' ')
				}
				for _, link := range inner.links {
					links[link] = true
				}
				for _, img := range inner.files {
					delta := v.at + 1 - len(inlinePrefix)
					img.start += delta
					img.end += delta
					img.idStart += delta
					img.idEnd += delta
					out.files = append(out.files, img)
				}
			}
		case *ma.Text:
			s := string(v.Value(src))
			if !v.IsRaw() {
				s = ltDecoded(s)
			}
			visible.WriteString(s)
			if v.SoftLineBreak() || v.HardLineBreak() {
				visible.WriteByte(' ')
			}
		case *ma.String:
			visible.WriteString(string(v.Value))
		case *ma.AutoLink:
			visible.Write(v.Label(src))
		case *ma.Image:
			if strings.HasPrefix(strings.ToLower(ltDecoded(string(v.Destination))), "lantalk-file:") {
				return ma.WalkStop, ltError(source, 0, "본문 이미지 참조 형식이 올바르지 않습니다.")
			}
		case *ma.Link:
			if strings.HasPrefix(strings.ToLower(ltDecoded(string(v.Destination))), "lantalk-file:") {
				return ma.WalkStop, ltError(source, 0, "본문 첨부 링크 형식이 올바르지 않습니다.")
			}
		case *ma.FencedCodeBlock, *ma.CodeBlock:
			for i := 0; i < n.Lines().Len(); i++ {
				seg := n.Lines().At(i)
				visible.Write(seg.Value(src))
			}
			return ma.WalkSkipChildren, nil
		}
		return ma.WalkContinue, nil
	})
	if err != nil {
		return ltDocument{}, err
	}
	if open != nil {
		return ltDocument{}, ltError(source, open.at, "블록을 닫아야 합니다.")
	}
	out.search = wikiText(strings.Join(strings.Fields(visible.String()), " "))
	for link := range links {
		out.links = append(out.links, link)
	}
	sort.Strings(out.links)
	sort.Slice(out.files, func(i, j int) bool { return out.files[i].start < out.files[j].start })
	return out, nil
}

// Plain Markdown text for copy/restore placeholders. Escape the full punctuation
// set so captions cannot create links, images, a second extension, or a table.
func ltPlain(s string) string {
	var out strings.Builder
	for _, r := range s {
		if r == '\n' || r == '\r' {
			out.WriteByte(' ')
			continue
		}
		if r < 128 && util.IsPunct(byte(r)) {
			out.WriteByte('\\')
		}
		out.WriteRune(r)
	}
	return out.String()
}
func rewriteLTFiles(source string, doc ltDocument, replace func(ltFileRef) (string, bool)) string {
	// Descending offsets keep all earlier source spans stable.
	for i := len(doc.files) - 1; i >= 0; i-- {
		img := doc.files[i]
		value, whole := replace(img)
		if whole {
			source = source[:img.start] + value + source[img.end:]
		} else if value != "" {
			source = source[:img.idStart] + value + source[img.idEnd:]
		}
	}
	return source
}
