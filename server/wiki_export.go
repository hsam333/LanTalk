package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/yuin/goldmark"
	ma "github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	ta "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

const exportPageLimit = 200
const exportSizeLimit int64 = 200 << 20

var exportTooMany = problem{400, "한 번에 최대 200개 문서까지 내보낼 수 있습니다."}
var exportTooLarge = problem{413, "내보내기 용량 한도(200MB)를 초과했습니다."}

var exportTypes = map[string]string{
	"docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	"xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	"txt":  "text/plain; charset=utf-8",
	"md":   "text/markdown; charset=utf-8",
}

type exportPage struct {
	wikiPage
	RelDir   string `json:"rel_dir"`
	Stem     string `json:"file_stem"`
	IsParent bool   `json:"is_parent"`
}
type exportTree struct {
	RootID    string       `json:"root_id"`
	RootTitle string       `json:"root_title"`
	ZipName   string       `json:"zip_name"`
	IsTree    bool         `json:"is_tree"`
	Pages     []exportPage `json:"pages"`
}

func exportTruncate(s string, n int) string {
	for i := range s {
		if n == 0 {
			return s[:i]
		}
		n--
	}
	return s
}
func sanitizeExportName(title string) string {
	s := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || strings.ContainsRune("<>:\"/\\|?*", r) {
			return '_'
		}
		return r
	}, title)
	s = strings.Join(strings.Fields(s), " ")
	s = strings.Trim(s, " .")
	if s == "" {
		s = "문서"
	}
	s = strings.TrimRight(exportTruncate(s, 80), " .")
	stem, _, _ := strings.Cut(s, ".")
	stem = strings.ToUpper(strings.TrimSpace(stem))
	reserved := stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL"
	for _, prefix := range []string{"COM", "LPT"} {
		if digit, ok := strings.CutPrefix(stem, prefix); ok && len([]rune(digit)) == 1 && strings.Contains("123456789¹²³", digit) {
			reserved = true
		}
	}
	if reserved {
		s = "_" + exportTruncate(s, 79)
	}
	return s
}

// Reserve every supported extension (including PNG) so all formats share the
// exact same tree plan, even when a folder is named e.g. "보고서.docx".
type exportNames map[string]bool

func exportNameKeys(stem string, folder bool) []string {
	stem = strings.ToLower(stem)
	if folder {
		return []string{stem}
	}
	return []string{stem + ".docx", stem + ".xlsx", stem + ".md", stem + ".txt", stem + ".png"}
}
func (u exportNames) reserve(stem string, folder bool) string {
	for i := 0; ; i++ {
		s := stem
		if i > 0 {
			suffix := fmt.Sprintf(" (%d)", i)
			s = strings.TrimRight(exportTruncate(stem, 80-len(suffix)), " .") + suffix
		}
		keys := exportNameKeys(s, folder)
		ok := true
		for _, k := range keys {
			if u[k] {
				ok = false
				break
			}
		}
		if ok {
			for _, k := range keys {
				u[k] = true
			}
			return s
		}
	}
}

type exportNode struct {
	page     wikiPage
	children []*exportNode
}

func (o *operation) wikiExportTree(root wikiPage, includeTree bool) (exportTree, error) {
	out := exportTree{RootID: root.ID, RootTitle: root.Title, ZipName: sanitizeExportName(root.Title) + ".zip"}
	node := &exportNode{page: root}
	seen := map[string]bool{root.ID: true}
	if includeTree && root.Deleted == 0 {
		// Each parent query is bounded, reads only reachable active children,
		// and uses the same transaction/session snapshot as wikiItem.
		queue := []*exportNode{node}
		for len(queue) > 0 {
			n := queue[0]
			queue = queue[1:]
			rows, err := o.tx.Query(wikiSelect+"lt_dec(w.content),''"+wikiFrom+"w.parent_id=? and w.deleted_at=0 limit 201", o.user.Id, n.page.ID)
			if err != nil {
				return out, err
			}
			for rows.Next() {
				p, e := scanWiki(rows)
				if e != nil {
					rows.Close()
					return out, e
				}
				if seen[p.ID] {
					continue
				}
				if len(seen) >= exportPageLimit {
					rows.Close()
					return out, exportTooMany
				}
				seen[p.ID] = true
				child := &exportNode{page: p}
				n.children = append(n.children, child)
				queue = append(queue, child)
			}
			err = rows.Err()
			rows.Close()
			if err != nil {
				return out, err
			}
			sort.Slice(n.children, func(i, j int) bool {
				a, b := n.children[i].page, n.children[j].page
				if a.Sort != b.Sort {
					return a.Sort < b.Sort
				}
				x, y := strings.ToLower(a.Title), strings.ToLower(b.Title)
				if x != y {
					return x < y
				}
				return a.ID < b.ID
			})
		}
	}
	out.IsTree = len(node.children) > 0
	var size int64
	var walk func(*exportNode, string, string) error
	walk = func(n *exportNode, dir, stem string) error {
		p, e := o.wikiExportFiles(n.page)
		if e != nil {
			return e
		}
		item := exportPage{wikiPage: p, RelDir: dir, Stem: stem, IsParent: len(n.children) > 0}
		// Count the actual JSON shape, including escape expansion and attachment
		// metadata, before retaining a subtree for the PNG client.
		encoded, e := json.Marshal(item)
		if e != nil {
			return e
		}
		size += int64(len(encoded)) + 1
		if size > exportSizeLimit-4096 {
			return exportTooLarge
		}
		out.Pages = append(out.Pages, item)
		names := exportNames{}
		names.reserve(stem, false)
		for _, child := range n.children {
			cStem := sanitizeExportName(child.page.Title)
			if len(child.children) > 0 {
				d := names.reserve(cStem, true)
				if e := walk(child, dir+"/"+d, cStem); e != nil {
					return e
				}
			} else {
				if e := walk(child, dir, names.reserve(cStem, false)); e != nil {
					return e
				}
			}
		}
		return nil
	}
	stem := sanitizeExportName(root.Title)
	dir := ""
	if out.IsTree {
		dir = stem
	}
	if e := walk(node, dir, stem); e != nil {
		return out, e
	}
	return out, nil
}

// Both the compressed output and the sum of the uncompressed document parts
// are bounded. Stage in memory, not a plaintext file on the encrypted server,
// so a limit/cancellation error can be returned before sending HTTP 200.
type exportBudget struct {
	ctx  context.Context
	left int64
}
type exportBounded struct {
	w      io.Writer
	budget *exportBudget
}

func (b exportBounded) Write(p []byte) (int, error) {
	if e := b.budget.ctx.Err(); e != nil {
		return 0, e
	}
	if int64(len(p)) > b.budget.left {
		return 0, exportTooLarge
	}
	n, e := b.w.Write(p)
	b.budget.left -= int64(n)
	return n, e
}
func exportEntry(z *zip.Writer, name string, modified int64) (io.Writer, error) {
	t := time.UnixMilli(modified).UTC()
	// DOS timestamps cannot represent dates outside 1980..2107.
	if t.Year() < 1980 {
		t = time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC)
	}
	if t.Year() > 2107 {
		t = time.Date(2107, 12, 31, 23, 59, 58, 0, time.UTC)
	}
	return z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Flags: 0x800, NonUTF8: false, Modified: t})
}
func (a *app) wikiExport(w http.ResponseWriter, r *http.Request, id string, user account, key string) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	q, e := url.ParseQuery(r.URL.RawQuery)
	format, tree := q.Get("format"), q.Get("tree")
	if e != nil || exportTypes[format] == "" || len(q["format"]) != 1 || len(q["tree"]) > 1 || tree != "" && tree != "0" && tree != "1" {
		reject(w, 400, invalid.text)
		return
	}
	o := wikiRequest{operation: &operation{user: user, key: key}}
	e = o.begin(r.Context(), a.db)
	if o.tx != nil {
		defer o.tx.Rollback()
	}
	var plan exportTree
	if e == nil {
		var p wikiPage
		p, e = o.wikiItem(id)
		if e == nil {
			plan, e = o.wikiExportTree(p, tree == "1")
		}
	}
	if e == nil {
		e = o.tx.Commit()
	}
	if e != nil {
		exportReject(w, e)
		return
	}
	// Keep a long generation deadline, then refresh the idle write deadline
	// on each output write. The request context still cancels computation.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(2 * time.Minute))
	budget := &exportBudget{ctx: r.Context(), left: exportSizeLimit}
	var buf bytes.Buffer
	target := exportBounded{&buf, &exportBudget{ctx: r.Context(), left: exportSizeLimit}}
	typ, name := exportTypes[format], plan.Pages[0].Stem+"."+format
	if plan.IsTree {
		typ, name = "application/zip", plan.ZipName
		z := zip.NewWriter(target)
		for _, page := range plan.Pages {
			var dst io.Writer
			dst, e = exportEntry(z, page.RelDir+"/"+page.Stem+"."+format, page.Updated)
			if e == nil {
				e = a.exportDocument(dst, budget, page.wikiPage, format, user, key)
			}
			if e != nil {
				break
			}
		}
		ce := z.Close()
		if e == nil {
			e = ce
		}
	} else {
		e = a.exportDocument(target, budget, plan.Pages[0].wikiPage, format, user, key)
	}
	if e != nil {
		exportReject(w, e)
		return
	}
	// Recheck session and trashed-page visibility after potentially lengthy
	// document/image generation. Never return a revoked authorization.
	check := wikiRequest{operation: &operation{user: user, key: key}}
	e = check.begin(r.Context(), a.db)
	if check.tx != nil {
		defer check.tx.Rollback()
	}
	if e == nil {
		for _, p := range plan.Pages {
			if _, e = check.wikiItem(p.ID); e != nil {
				break
			}
		}
	}
	if e == nil {
		e = check.tx.Commit()
	}
	if e != nil {
		exportReject(w, e)
		return
	}
	fallback := "document." + format
	if plan.IsTree {
		fallback = "document.zip"
	}
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Content-Disposition", "attachment; filename=\""+fallback+"\"; filename*=UTF-8''"+strings.ReplaceAll(url.QueryEscape(name), "+", "%20"))
	w.Header().Set("Content-Length", strconv.Itoa(buf.Len()))
	w.WriteHeader(200)
	// Avoid bytes.Buffer.WriteTo's single potentially very large write.
	_, _ = io.Copy(w, io.LimitReader(&buf, int64(buf.Len())))
}
func exportReject(w http.ResponseWriter, e error) {
	var p problem
	if errors.As(e, &p) {
		reject(w, p.code, p.text)
		return
	}
	reject(w, 500, "위키 내보내기에 실패했습니다")
}
func exportMeta(p wikiPage) string {
	s := fmt.Sprintf("작성: %s · 수정: %s (%s) · v%d", p.AuthorName, p.EditorName, time.UnixMilli(p.Updated).In(korea).Format("2006-01-02 15:04"), p.Version)
	for _, t := range p.Tags {
		s += " #" + t
	}
	return s
}

type exportMark struct {
	bold, italic, strike, underline, code bool
	color, bg, vert                       string
}
type exportRun struct {
	text  string
	mark  exportMark
	image string
	width int
	align string
}
type exportBlock struct {
	kind, align, label, prefix string
	level, indent              int
	runs                       []exportRun
	children                   []exportBlock
	table                      *exportTable
}
type exportCell struct {
	runs              []exportRun
	anchor            ltCoord
	rows, cols        int
	bg, align, valign string
	header            bool
}
type exportTable struct {
	cells           [][]exportCell
	widths, heights []int
}

// Legacy uses GFM minus LT extensions, retaining the same table size guard.
var exportLegacy = goldmark.New(goldmark.WithExtensions(extension.Strikethrough, extension.Linkify, extension.TaskList),
	goldmark.WithParserOptions(parser.WithParagraphTransformers(util.Prioritized(ltTableTransformer{}, 200)),
		parser.WithASTTransformers(util.Prioritized(extension.NewTableASTTransformer(), 0))))

func exportParse(p wikiPage) ([]exportBlock, error) {
	src := []byte(p.Content)
	pc := parser.NewContext()
	m := exportLegacy
	if p.Format == 1 {
		m = ltMarkdown
		if ranges := ltCodeRanges(p.Content); len(ranges) > 0 {
			pc.Set(ltCodeRangesKey, ranges)
		}
	}
	root := m.Parser().Parse(text.NewReader(src), parser.WithContext(pc))
	if pc.Get(ltTableErrorKey) != nil {
		return nil, exportTooLarge
	}
	// A pathological legacy document must fail explicitly rather than silently
	// losing deeply nested blocks or creating an unbounded recursive renderer.
	depth := 0
	if err := ma.Walk(root, func(n ma.Node, enter bool) (ma.WalkStatus, error) {
		if !enter {
			depth--
			return ma.WalkContinue, nil
		}
		depth++
		if depth > 64 {
			return ma.WalkStop, problem{400, "내보내기 문서 중첩 한도를 초과했습니다."}
		}
		if t, ok := n.(*ta.Table); p.Format == 1 && ok {
			if _, e := ltCheckTable(t, src); e != nil {
				return ma.WalkStop, e
			}
		}
		return ma.WalkContinue, nil
	}); err != nil {
		return nil, err
	}
	return exportBlocks(root.FirstChild(), nil, src, p.Format == 1, 0), nil
}
func exportInline(n ma.Node, src []byte, mark exportMark, depth int) []exportRun {
	if depth > 1024 {
		// Valid LT labels have at most 16 nested custom marks. If an
		// unusually deep inline still reaches this guard, keep its plain text.
		var out []exportRun
		for ; n != nil; n = n.NextSibling() {
			out = append(out, exportRun{text: string(n.Text(src)), mark: mark})
		}
		return out
	}
	var out []exportRun
	add := func(s string, m exportMark) {
		if s != "" {
			out = append(out, exportRun{text: s, mark: m})
		}
	}
	for ; n != nil; n = n.NextSibling() {
		m := mark
		switch v := n.(type) {
		case *ma.Text:
			s := string(v.Value(src))
			if !v.IsRaw() {
				s = ltDecoded(s)
			}
			add(s, m)
			if v.HardLineBreak() {
				add("\n", m)
			} else if v.SoftLineBreak() {
				add(" ", m)
			}
		case *ma.String:
			add(string(v.Value), m)
		case *ma.Emphasis:
			if v.Level == 2 {
				m.bold = true
			} else {
				m.italic = true
			}
			out = append(out, exportInline(v.FirstChild(), src, m, depth+1)...)
		case *ta.Strikethrough:
			m.strike = true
			out = append(out, exportInline(v.FirstChild(), src, m, depth+1)...)
		case *ma.CodeSpan:
			m.code = true
			var s strings.Builder
			for ch := v.FirstChild(); ch != nil; ch = ch.NextSibling() {
				if x, ok := ch.(*ma.Text); ok {
					s.WriteString(strings.ReplaceAll(string(x.Value(src)), "\n", " "))
				}
			}
			add(s.String(), m)
		case *ta.TaskCheckBox:
			if v.IsChecked {
				add("☑ ", m)
			} else {
				add("☐ ", m)
			}
		case *ma.AutoLink:
			add(string(v.Label(src)), m)
		case *ma.Link:
			out = append(out, exportInline(v.FirstChild(), src, m, depth+1)...)
			add(" ("+ltDecoded(string(v.Destination))+")", m)
		case *ma.Image:
			label := exportRunText(exportInline(v.FirstChild(), src, m, depth+1))
			// External images are never fetched, nor encoded as active links.
			add("[이미지: "+label+"]", m)
		case *ltInline:
			switch v.kind {
			case "mark":
				if v.attrs["color"] != "" {
					m.color = v.attrs["color"]
				}
				if v.attrs["bg"] != "" {
					m.bg = v.attrs["bg"]
				}
				if _, ok := v.attrs["u"]; ok {
					m.underline = true
				}
				if _, ok := v.attrs["b"]; ok {
					m.bold = true
				}
				if _, ok := v.attrs["sub"]; ok {
					m.vert = "subscript"
				}
				if _, ok := v.attrs["sup"]; ok {
					m.vert = "superscript"
				}
				inner := []byte("x " + v.label)
				pc := parser.NewContext()
				if v.cell {
					pc.Set(ltCellContextKey, true)
				}
				doc := ltMarkdown.Parser().Parse(text.NewReader(inner), parser.WithContext(pc))
				runs := exportInline(doc.FirstChild().FirstChild(), inner, m, depth+1)
				// Goldmark may split the synthetic prefix across Text nodes.
				// Remove it across run boundaries, never from the user's label.
				skip := len("x ")
				for i := range runs {
					if skip == 0 {
						break
					}
					n := min(skip, len(runs[i].text))
					runs[i].text = runs[i].text[n:]
					skip -= n
				}
				for len(runs) > 0 && runs[0].image == "" && runs[0].text == "" {
					runs = runs[1:]
				}
				out = append(out, runs...)
			case "file":
				if v.file.image {
					width, _ := strconv.Atoi(v.attrs["w"])
					if width == 0 {
						width = 100
					}
					out = append(out, exportRun{text: v.label, image: v.file.id, width: width, align: v.attrs["align"], mark: m})
				} else {
					m.color = "teal"
					add("[첨부: "+v.label+"]", m)
				}
			case "link":
				m.color = "teal"
				m.underline = true
				add(v.label, m)
			case "break":
				add("\n", m)
			default:
				add(v.label, m)
			}
		case *ma.RawHTML:
			// Keep literal HTML as text; no HTML or active content in outputs.
			for i := 0; i < v.Segments.Len(); i++ {
				seg := v.Segments.At(i)
				add(string(seg.Value(src)), m)
			}
		default:
			out = append(out, exportInline(n.FirstChild(), src, m, depth+1)...)
		}
	}
	return out
}
func exportRunText(runs []exportRun) string {
	var b strings.Builder
	for _, r := range runs {
		if r.image != "" {
			b.WriteString("[이미지: " + r.text + "]")
		} else {
			b.WriteString(r.text)
		}
	}
	return b.String()
}
func exportCode(n ma.Node, src []byte) string {
	var b strings.Builder
	for i := 0; i < n.Lines().Len(); i++ {
		seg := n.Lines().At(i)
		b.Write(seg.Value(src))
	}
	return strings.TrimSuffix(b.String(), "\n")
}
func exportBlocks(start, end ma.Node, src []byte, lt bool, depth int) []exportBlock {
	if depth > 64 {
		return nil
	}
	var out []exportBlock
	for n := start; n != nil && n != end; n = n.NextSibling() {
		switch v := n.(type) {
		case *ltMarker:
			if v.marker == ":::lt-note" || v.marker == ":::lt-toggle" || v.marker == ":::lt-align" {
				stop := n.NextSibling()
				for ; stop != nil; stop = stop.NextSibling() {
					if m, ok := stop.(*ltMarker); ok && m.marker == ":::" {
						break
					}
				}
				if stop == nil {
					continue
				}
				children := exportBlocks(n.NextSibling(), stop, src, lt, depth+1)
				out = append(out, exportBlock{kind: strings.TrimPrefix(v.marker, ":::lt-"), label: ltDecoded(v.args), children: children})
				n = stop
			}
		case *ma.Heading:
			out = append(out, exportBlock{kind: "heading", level: v.Level, runs: exportInline(v.FirstChild(), src, exportMark{}, 0)})
		case *ma.Paragraph, *ma.TextBlock:
			out = append(out, exportBlock{kind: "paragraph", runs: exportInline(n.FirstChild(), src, exportMark{}, 0)})
		case *ma.FencedCodeBlock, *ma.CodeBlock:
			out = append(out, exportBlock{kind: "code", runs: []exportRun{{text: exportCode(n, src), mark: exportMark{code: true}}}})
		case *ma.ThematicBreak:
			out = append(out, exportBlock{kind: "rule"})
		case *ma.Blockquote:
			out = append(out, exportBlock{kind: "quote", children: exportBlocks(n.FirstChild(), nil, src, lt, depth+1)})
		case *ma.List:
			i := v.Start
			for ch := n.FirstChild(); ch != nil; ch = ch.NextSibling() {
				prefix := "- "
				if v.IsOrdered() {
					prefix = strconv.Itoa(i) + ". "
					i++
				}
				out = append(out, exportBlock{kind: "list", prefix: prefix, children: exportBlocks(ch.FirstChild(), nil, src, lt, depth+1)})
			}
		case *ta.Table:
			out = append(out, exportBlock{kind: "table", table: exportBuildTable(v, src, lt)})
		case *ma.HTMLBlock:
			out = append(out, exportBlock{kind: "paragraph", runs: []exportRun{{text: exportCode(n, src)}}})
		default:
			out = append(out, exportBlocks(n.FirstChild(), nil, src, lt, depth+1)...)
		}
	}
	return out
}
func exportBuildTable(t *ta.Table, src []byte, lt bool) *exportTable {
	rows, cols := t.ChildCount(), len(t.Alignments)
	out := &exportTable{cells: make([][]exportCell, rows), widths: make([]int, cols), heights: make([]int, rows)}
	attrs := map[string]string{}
	if m, ok := t.PreviousSibling().(*ltMarker); lt && ok && m.marker == "{lt-table" && ltTableAttrs(m.args, rows, cols) {
		for _, field := range strings.Fields(strings.TrimSuffix(m.args, "}")) {
			k, v, _ := strings.Cut(field, "=")
			attrs[k] = v
		}
	}
	if s := attrs["cols"]; s != "" {
		for i, v := range strings.Split(s, ",") {
			out.widths[i], _ = strconv.Atoi(v)
		}
	}
	indexed := func(key string) map[string]string {
		m := map[string]string{}
		for _, v := range strings.Split(attrs[key], ",") {
			k, value, ok := strings.Cut(v, ":")
			if ok {
				m[k] = value
			}
		}
		return m
	}
	align, bg, valign, heights := indexed("align"), indexed("bg"), indexed("valign"), indexed("rows")
	for i, r := 0, t.FirstChild(); r != nil; i, r = i+1, r.NextSibling() {
		out.cells[i] = make([]exportCell, cols)
		out.heights[i], _ = strconv.Atoi(heights[strconv.Itoa(i+1)])
		for j, c := 0, r.FirstChild(); c != nil && j < cols; j, c = j+1, c.NextSibling() {
			pos := ltCoord{i, j}
			point := pos
			if lt {
				switch ltCellRaw(c, src) {
				case "{<}":
					if j > 0 {
						point = out.cells[i][j-1].anchor
					}
				case "{^}":
					if i > 1 {
						point = out.cells[i-1][j].anchor
					}
				}
			}
			k := fmt.Sprintf("%d.%d", i+1, j+1)
			a := align[strconv.Itoa(j+1)]
			if a == "" && j < len(t.Alignments) {
				a = t.Alignments[j].String()
				if a == "none" {
					a = ""
				}
			}
			v := exportCell{anchor: point, rows: 1, cols: 1, header: i == 0 || attrs["headercol"] == "1" && j == 0, bg: bg[k], align: a, valign: valign[k]}
			if point == pos {
				v.runs = exportInline(c.FirstChild(), src, exportMark{}, 0)
			}
			out.cells[i][j] = v
			if point != pos {
				a := &out.cells[point.r][point.c]
				a.rows = max(a.rows, i-point.r+1)
				a.cols = max(a.cols, j-point.c+1)
			}
		}
	}
	return out
}

var exportNoteLabels = map[string]string{"info": "안내", "warn": "주의", "ok": "확인", "err": "경고"}

func exportTextBlocks(w io.Writer, blocks []exportBlock, indent string) error {
	for _, b := range blocks {
		s := exportRunText(b.runs)
		switch b.kind {
		case "heading":
			s = strings.Repeat("#", b.level) + " " + s
		case "quote":
			if e := exportTextBlocks(w, b.children, indent+"> "); e != nil {
				return e
			}
			continue
		case "toggle", "note", "align":
			if b.kind != "align" {
				label := "▶ " + b.label
				if b.kind == "note" {
					label = "[" + exportNoteLabels[b.label] + "]"
				}
				if _, e := fmt.Fprintln(w, indent+label); e != nil {
					return e
				}
			}
			if e := exportTextBlocks(w, b.children, indent+"  "); e != nil {
				return e
			}
			continue
		case "list":
			if len(b.children) > 0 {
				children := append([]exportBlock(nil), b.children...)
				if children[0].kind == "paragraph" {
					children[0].runs = append([]exportRun{{text: b.prefix}}, children[0].runs...)
				}
				if e := exportTextBlocks(w, children[:1], indent); e != nil {
					return e
				}
				if e := exportTextBlocks(w, children[1:], indent+"  "); e != nil {
					return e
				}
			}
			continue
		case "code":
			s = "    " + strings.ReplaceAll(s, "\n", "\n"+indent+"    ")
		case "rule":
			s = "---"
		case "table":
			widths := make([]int, len(b.table.widths))
			for _, row := range b.table.cells {
				for i, cell := range row {
					widths[i] = max(widths[i], min(80, len([]rune(strings.ReplaceAll(exportRunText(cell.runs), "\n", " / ")))))
				}
			}
			for _, row := range b.table.cells {
				var parts []string
				for i, cell := range row {
					value := strings.ReplaceAll(exportRunText(cell.runs), "\n", " / ")
					parts = append(parts, value+strings.Repeat(" ", max(0, widths[i]-len([]rune(value)))))
				}
				if _, e := fmt.Fprintln(w, indent+"| "+strings.Join(parts, " | ")+" |"); e != nil {
					return e
				}
			}
			continue
		}
		s = strings.ReplaceAll(s, "☑ ", "[x] ")
		s = strings.ReplaceAll(s, "☐ ", "[ ] ")
		if _, e := fmt.Fprintln(w, indent+s+"\n"); e != nil {
			return e
		}
	}
	return nil
}
func (a *app) exportDocument(dst io.Writer, budget *exportBudget, p wikiPage, format string, user account, key string) error {
	if e := budget.ctx.Err(); e != nil {
		return e
	}
	if format == "md" {
		w := exportBounded{dst, budget}
		first, _, _ := strings.Cut(strings.TrimSpace(p.Content), "\n")
		if strings.TrimSpace(first) != "# "+p.Title {
			if _, e := fmt.Fprint(w, "# "+p.Title+"\n\n"); e != nil {
				return e
			}
		}
		_, e := io.WriteString(w, p.Content)
		return e
	}
	blocks, e := exportParse(p)
	if e != nil {
		return e
	}
	switch format {
	case "txt":
		w := exportBounded{dst, budget}
		if _, e := fmt.Fprintf(w, "%s\n%s\n%s\n\n", p.Title, strings.Repeat("=", max(3, len([]rune(p.Title)))), exportMeta(p)); e != nil {
			return e
		}
		return exportTextBlocks(w, blocks, "")
	case "docx":
		return a.exportWord(dst, budget, p, blocks, user, key)
	case "xlsx":
		return exportExcel(dst, budget, p, blocks)
	}
	return invalid
}

// Keep only valid XML 1.0 characters; XML escaping is performed by the
// OOXML writer after this normalization.
func exportXMLText(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\n' && r != '\r' && r != '\t' || r == 0xfffe || r == 0xffff || r >= 0xd800 && r <= 0xdfff {
			return -1
		}
		return r
	}, s)
}
