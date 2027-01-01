package main

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"image"
	"io"
	"path/filepath"
	"strconv"
	"strings"
)

const xmlStart = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
const relNS = "http://schemas.openxmlformats.org/package/2006/relationships"
const officeRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
const wordNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
const sheetNS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const borderColor = "CBD5E1"

var exportColors = map[string]string{"muted": "64748B", "teal": "0F766E", "blue": "2563EB", "red": "DC2626", "amber": "B45309", "green": "15803D", "purple": "7C3AED"}
var exportMarkBgs = map[string]string{"yellow": "FEF08A", "mint": "CCFBF1", "blue": "DBEAFE", "red": "FEE2E2", "purple": "EDE9FE", "gray": "E2E8F0"}
var exportCellBgs = map[string]string{"teal": "D7F1EC", "yellow": "FEF3C7", "red": "FEE2E2", "blue": "DBEAFE", "gray": "E5E7EB"}
var exportNoteColors = map[string]string{"info": "0F766E", "warn": "D97706", "ok": "15803D", "err": "DC2626"}
var exportNoteBgs = map[string]string{"info": "E6F5F2", "warn": "FEF3C7", "ok": "DCFCE7", "err": "FEE2E2"}

// A part is written incrementally into its ZIP entry with an error latch:
// XML/IO/size errors cannot silently produce a successful partial package.
type exportXML struct {
	w   io.Writer
	err error
}

func (x *exportXML) raw(s string) {
	if x.err != nil {
		return
	}
	_, x.err = io.WriteString(x.w, s)
}
func (x *exportXML) f(s string, args ...any) {
	if x.err == nil {
		x.raw(fmt.Sprintf(s, args...))
	}
}
func (x *exportXML) text(s string) {
	if x.err == nil {
		x.err = xml.EscapeText(x.w, []byte(exportXMLText(s)))
	}
}
func (x *exportXML) elem(tag, s string) { x.raw("<" + tag + ">"); x.text(s); x.raw("</" + tag + ">") }

type exportPackage struct {
	z        *zip.Writer
	budget   *exportBudget
	modified int64
}

func (p exportPackage) part(name string, fn func(*exportXML)) error {
	w, e := exportEntry(p.z, name, p.modified)
	if e != nil {
		return e
	}
	x := &exportXML{w: exportBounded{w, p.budget}}
	x.raw(xmlStart)
	fn(x)
	return x.err
}
func (p exportPackage) binary(name string, b []byte) error {
	w, e := exportEntry(p.z, name, p.modified)
	if e != nil {
		return e
	}
	_, e = (exportBounded{w, p.budget}).Write(b)
	return e
}
func (p exportPackage) rootRel(target string) error {
	return p.part("_rels/.rels", func(x *exportXML) {
		x.f(`<Relationships xmlns="%s"><Relationship Id="rId1" Type="%sofficeDocument" Target="%s"/></Relationships>`, relNS, officeRel, target)
	})
}
func (x *exportXML) contentTypesStart() {
	x.raw(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`)
}
func (x *exportXML) override(path, mime string) {
	x.f(`<Override PartName="/%s" ContentType="%s"/>`, path, mime)
}

type exportImage struct {
	file, rel, name string
	width, height   int
}
type wordExport struct {
	x       *exportXML
	images  map[string]exportImage
	names   map[string]string
	drawing int
}

func (a *app) exportWordImage(ctxBudget *exportBudget, p wikiPage, id string, user account, key string) ([]byte, int, int, string) {
	if !ltUUID(id) || ctxBudget.ctx.Err() != nil {
		return nil, 0, 0, ""
	}
	if !a.wikiOriginalAllowed(ctxBudget.ctx, p.ID, id, user.Id, key) {
		return nil, 0, 0, ""
	}
	f, e := a.storage.openStoredFile(filepath.Join(a.dir, "files", id))
	if e != nil {
		return nil, 0, 0, ""
	}
	defer f.Close()
	if f.Size() < 1 || f.Size() > ltImageLimit {
		return nil, 0, 0, ""
	}
	b, e := io.ReadAll(io.LimitReader(f, ltImageLimit+1))
	if e != nil || int64(len(b)) != f.Size() {
		return nil, 0, 0, ""
	}
	cfg, kind, e := image.DecodeConfig(bytes.NewReader(b))
	if e != nil || kind != "png" && kind != "jpeg" || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > ltMaxDim || cfg.Height > ltMaxDim || int64(cfg.Width)*int64(cfg.Height) > ltMaxPixels {
		return nil, 0, 0, ""
	}
	if !a.wikiOriginalAllowed(ctxBudget.ctx, p.ID, id, user.Id, key) {
		return nil, 0, 0, ""
	}
	if kind == "jpeg" {
		kind = "jpg"
	}
	return b, cfg.Width, cfg.Height, kind
}
func exportEachRun(blocks []exportBlock, fn func(exportRun) error) error {
	for _, block := range blocks {
		for _, r := range block.runs {
			if e := fn(r); e != nil {
				return e
			}
		}
		if block.table != nil {
			for _, row := range block.table.cells {
				for _, c := range row {
					for _, r := range c.runs {
						if e := fn(r); e != nil {
							return e
						}
					}
				}
			}
		}
		if e := exportEachRun(block.children, fn); e != nil {
			return e
		}
	}
	return nil
}
func (a *app) exportWord(dst io.Writer, budget *exportBudget, p wikiPage, blocks []exportBlock, user account, key string) error {
	return a.writeWordDocument(dst, budget, p, exportMeta(p), blocks, func(pack exportPackage, id, stem string) (int, int, string, error) {
		b, w, h, ext := a.exportWordImage(budget, p, id, user, key)
		if b == nil {
			return 0, 0, "", nil
		}
		return w, h, ext, pack.binary(stem+"."+ext, b)
	})
}

// A loader owns its source ACL and writes only to the provided ZIP entry stem.
type wordImageLoader func(pack exportPackage, id, stem string) (width, height int, ext string, err error)

func (a *app) writeWordDocument(dst io.Writer, budget *exportBudget, p wikiPage, meta string, blocks []exportBlock, load wordImageLoader) error {
	z := zip.NewWriter(dst)
	pack := exportPackage{z, budget, p.Updated}
	defer z.Close()
	images := map[string]exportImage{}
	attempted := map[string]bool{}
	names := map[string]string{}
	for _, f := range p.Files {
		if !f.Deleted {
			names[f.ID] = f.Name
		}
	}
	order := []exportImage{}
	e := exportEachRun(blocks, func(r exportRun) error {
		if load == nil || r.image == "" || attempted[r.image] {
			return nil
		}
		attempted[r.image] = true
		i := len(order) + 1
		w, h, ext, err := load(pack, r.image, fmt.Sprintf("word/media/image%d", i))
		if err != nil {
			return err
		}
		if ext == "" {
			return nil
		}
		img := exportImage{file: fmt.Sprintf("image%d.%s", i, ext), rel: fmt.Sprintf("rIdImage%d", i), name: names[r.image], width: w, height: h}
		images[r.image] = img
		order = append(order, img)
		return nil
	})
	if e != nil {
		return e
	}
	if e = pack.part("[Content_Types].xml", func(x *exportXML) {
		x.contentTypesStart()
		x.raw(`<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>`)
		x.override("word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml")
		x.override("word/styles.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml")
		x.override("word/numbering.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml")
		x.raw("</Types>")
	}); e != nil {
		return e
	}
	if e = pack.rootRel("word/document.xml"); e != nil {
		return e
	}
	if e = pack.part("word/_rels/document.xml.rels", func(x *exportXML) {
		x.f(`<Relationships xmlns="%s"><Relationship Id="rIdStyles" Type="%sstyles" Target="styles.xml"/><Relationship Id="rIdNumbering" Type="%snumbering" Target="numbering.xml"/>`, relNS, officeRel, officeRel)
		for _, img := range order {
			x.f(`<Relationship Id="%s" Type="%simage" Target="media/%s"/>`, img.rel, officeRel, img.file)
		}
		x.raw("</Relationships>")
	}); e != nil {
		return e
	}
	if e = pack.part("word/styles.xml", wordStyles); e != nil {
		return e
	}
	if e = pack.part("word/numbering.xml", wordNumbering); e != nil {
		return e
	}
	if e = pack.part("word/document.xml", func(x *exportXML) {
		x.f(`<w:document xmlns:w="%s" xmlns:r="%s" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>`, wordNS, strings.TrimSuffix(officeRel, "/"))
		d := &wordExport{x: x, images: images, names: names}
		d.paragraph([]exportRun{{text: p.Title}}, wordPara{style: "Heading1"}, false)
		d.paragraph([]exportRun{{text: meta, mark: exportMark{color: "muted"}}}, wordPara{meta: true}, false)
		d.blocks(blocks, wordPara{})
		x.raw(`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1273" w:right="1273" w:bottom="1273" w:left="1273" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`)
	}); e != nil {
		return e
	}
	return z.Close()
}
func wordStyles(x *exportXML) {
	x.f(`<w:styles xmlns:w="%s"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Malgun Gothic" w:hAnsi="Malgun Gothic" w:eastAsia="Malgun Gothic" w:cs="Malgun Gothic"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>`, wordNS)
	for i := 1; i <= 6; i++ {
		x.f(`<w:style w:type="paragraph" w:styleId="Heading%d"><w:name w:val="heading %d"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="%d"/></w:pPr><w:rPr><w:b/><w:color w:val="172554"/><w:sz w:val="%d"/></w:rPr></w:style>`, i, i, i-1, max(24, 42-i*4))
	}
	x.raw("</w:styles>")
}
func wordNumbering(x *exportXML) {
	x.f(`<w:numbering xmlns:w="%s">`, wordNS)
	for i := 0; i < 2; i++ {
		kind, symbol := "bullet", "•"
		if i == 1 {
			kind, symbol = "decimal", "%1."
		}
		x.f(`<w:abstractNum w:abstractNumId="%d"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="%s"/><w:lvlText w:val="%s"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="240"/></w:pPr></w:lvl></w:abstractNum>`, i, kind, symbol)
	}
	for i := 0; i < 2; i++ {
		x.f(`<w:num w:numId="%d"><w:abstractNumId w:val="%d"/></w:num>`, i+1, i)
	}
	x.raw("</w:numbering>")
}

type wordPara struct {
	style, align            string
	indent                  int
	quote, code, rule, meta bool
}

func (d *wordExport) run(r exportRun, meta, bold bool) {
	x := d.x
	m := r.mark
	if r.image != "" {
		if img, ok := d.images[r.image]; ok {
			d.image(img, r.width, r.text)
			if r.text != "" {
				d.run(exportRun{text: "\n" + r.text, mark: exportMark{color: "muted"}}, true, false)
			}
			return
		}
		label := r.text
		if label == "" {
			label = d.names[r.image]
			if label == "" {
				label = "원본 없음"
			}
		}
		r.text = "[이미지: " + label + "]"
	}
	x.raw("<w:r><w:rPr>")
	if m.code {
		x.raw(`<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Malgun Gothic"/>`)
	}
	if m.bold || bold {
		x.raw("<w:b/>")
	}
	if m.italic {
		x.raw("<w:i/>")
	}
	if m.strike {
		x.raw("<w:strike/>")
	}
	if meta {
		x.raw(`<w:color w:val="666666"/><w:sz w:val="18"/>`)
	} else if v := exportColors[m.color]; v != "" {
		x.f(`<w:color w:val="%s"/>`, v)
	}
	if m.underline {
		x.raw(`<w:u w:val="single"/>`)
	}
	bg := exportMarkBgs[m.bg]
	if bg == "" && m.code {
		bg = "F1F5F9"
	}
	if bg != "" {
		x.f(`<w:shd w:val="clear" w:color="auto" w:fill="%s"/>`, bg)
	}
	if m.vert != "" {
		x.f(`<w:vertAlign w:val="%s"/>`, m.vert)
	}
	x.raw("</w:rPr>")
	for i, line := range strings.Split(r.text, "\n") {
		if i > 0 {
			x.raw("<w:br/>")
		}
		for j, s := range strings.Split(line, "\t") {
			if j > 0 {
				x.raw("<w:tab/>")
			}
			x.raw(`<w:t xml:space="preserve">`)
			x.text(s)
			x.raw("</w:t>")
		}
	}
	x.raw("</w:r>")
}
func (d *wordExport) image(img exportImage, percent int, caption string) {
	d.drawing++
	w := min(int64(img.width)*9525, int64(5943600)*int64(max(1, min(100, percent)))/100)
	h := max(int64(1), w*int64(img.height)/int64(img.width))
	// Portrait originals must also fit the printable page height.
	if h > 10058400 {
		w = max(1, w*10058400/h)
		h = 10058400
	}
	x := d.x
	x.f(`<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="%d" cy="%d"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="%d" name="Image %d" descr="`, w, h, d.drawing, d.drawing)
	x.text(caption)
	x.f(`"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="%d" name="%s"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="%s"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`, d.drawing, img.file, img.rel, w, h)
}
func (d *wordExport) paragraph(runs []exportRun, p wordPara, bold bool) {
	x := d.x
	caption := ""
	var standalone exportImage
	hasStandalone := false
	if len(runs) == 1 && runs[0].image != "" {
		if img, ok := d.images[runs[0].image]; ok {
			caption = runs[0].text
			standalone, hasStandalone = img, true
		}
	}
	for _, r := range runs {
		if r.image != "" && r.align != "" {
			p.align = r.align
			break
		}
	}
	x.raw("<w:p><w:pPr>")
	if p.style != "" {
		x.f(`<w:pStyle w:val="%s"/>`, p.style)
	}
	if p.quote || p.rule || p.code {
		x.raw("<w:pBdr>")
		if p.code {
			x.raw(`<w:top w:val="single" w:sz="4" w:color="CBD5E1"/>`)
		}
		if p.quote {
			x.raw(`<w:left w:val="single" w:sz="18" w:space="6" w:color="94A3B8"/>`)
		}
		if p.rule {
			x.raw(`<w:bottom w:val="single" w:sz="6" w:space="4" w:color="CBD5E1"/>`)
		} else if p.code {
			x.raw(`<w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/>`)
		}
		x.raw("</w:pBdr>")
	}
	if p.code {
		x.raw(`<w:shd w:val="clear" w:color="auto" w:fill="F4F5F7"/>`)
	}
	if p.indent > 0 {
		x.f(`<w:ind w:left="%d"/>`, p.indent)
	}
	if ltOneOf(p.align, "left center right") {
		x.f(`<w:jc w:val="%s"/>`, p.align)
	}
	x.raw("</w:pPr>")
	if hasStandalone {
		d.image(standalone, runs[0].width, caption)
	} else {
		for _, r := range runs {
			d.run(r, p.meta, bold)
		}
	}
	x.raw("</w:p>")
	if caption != "" {
		d.paragraph([]exportRun{{text: caption}}, wordPara{align: p.align, meta: true}, false)
	}
}
func wordBorders(x *exportXML, accent string) {
	x.raw("<w:tblBorders>")
	for _, edge := range []string{"top", "left", "bottom", "right", "insideH", "insideV"} {
		c, size := borderColor, 4
		if edge == "left" && accent != "" {
			c, size = accent, 18
		}
		x.f(`<w:%s w:val="single" w:sz="%d" w:color="%s"/>`, edge, size, c)
	}
	x.raw("</w:tblBorders>")
}
func (d *wordExport) blocks(blocks []exportBlock, p wordPara) {
	for _, b := range blocks {
		q := p
		switch b.kind {
		case "heading":
			q.style = "Heading" + strconv.Itoa(b.level)
			d.paragraph(b.runs, q, false)
		case "code":
			q.code = true
			d.paragraph(b.runs, q, false)
		case "rule":
			q.rule = true
			d.paragraph(nil, q, false)
		case "quote":
			q.quote = true
			q.indent += 360
			d.blocks(b.children, q)
		case "align":
			q.align = b.label
			d.blocks(b.children, q)
		case "toggle":
			d.paragraph([]exportRun{{text: "▸ " + b.label}}, q, true)
			q.indent += 360
			d.blocks(b.children, q)
		case "note":
			d.x.raw(`<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/>`)
			wordBorders(d.x, exportNoteColors[b.label])
			d.x.raw(`</w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/>`)
			d.x.f(`<w:shd w:val="clear" w:color="auto" w:fill="%s"/></w:tcPr>`, exportNoteBgs[b.label])
			d.paragraph([]exportRun{{text: exportNoteLabels[b.label]}}, wordPara{}, true)
			d.blocks(b.children, wordPara{})
			d.paragraph(nil, wordPara{}, false)
			d.x.raw("</w:tc></w:tr></w:tbl>")
		case "table":
			d.table(b.table)
		case "list":
			q.indent += 360
			prefix := b.prefix
			if prefix == "- " {
				prefix = "• "
			}
			if len(b.children) > 0 {
				first := b.children[0]
				if first.kind == "paragraph" {
					runs := append([]exportRun{{text: prefix}}, first.runs...)
					d.paragraph(runs, q, false)
					d.blocks(b.children[1:], q)
				} else {
					d.paragraph([]exportRun{{text: prefix}}, q, false)
					d.blocks(b.children, q)
				}
			}
		default:
			d.paragraph(b.runs, q, false)
		}
	}
}
func wordWidths(t *exportTable) []int {
	out := append([]int(nil), t.widths...)
	total := 0
	for i, v := range out {
		if v == 0 {
			out[i] = 120
		}
		total += out[i]
	}
	if total == 0 {
		return out
	}
	used := 0
	for i, v := range out {
		out[i] = max(1, v*9360/total)
		used += out[i]
	}
	if len(out) > 0 {
		out[len(out)-1] += 9360 - used
	}
	return out
}
func (d *wordExport) table(t *exportTable) {
	x := d.x
	widths := wordWidths(t)
	x.raw(`<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/>`)
	wordBorders(x, "")
	x.raw(`<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>`)
	for _, w := range widths {
		x.f(`<w:gridCol w:w="%d"/>`, w)
	}
	x.raw("</w:tblGrid>")
	for r, row := range t.cells {
		x.raw("<w:tr>")
		if r == 0 || t.heights[r] > 0 {
			x.raw("<w:trPr>")
			if t.heights[r] > 0 {
				x.f(`<w:trHeight w:val="%d" w:hRule="atLeast"/>`, t.heights[r]*15)
			}
			if r == 0 {
				x.raw("<w:tblHeader/>")
			}
			x.raw("</w:trPr>")
		}
		for c := 0; c < len(row); {
			cell := row[c]
			a := cell.anchor
			anchor := t.cells[a.r][a.c]
			// Covered horizontal cells are represented by gridSpan, including
			// subsequent rows of a rectangular vertical merge.
			if c != a.c {
				c++
				continue
			}
			span := min(anchor.cols, len(row)-c)
			span = max(span, 1)
			w := 0
			for _, v := range widths[c : c+span] {
				w += v
			}
			x.f(`<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/>`, w)
			if span > 1 {
				x.f(`<w:gridSpan w:val="%d"/>`, span)
			}
			if anchor.rows > 1 {
				if a.r == r {
					x.raw(`<w:vMerge w:val="restart"/>`)
				} else {
					x.raw(`<w:vMerge w:val="continue"/>`)
				}
			}
			bg := exportCellBgs[anchor.bg]
			if bg == "" && anchor.header {
				bg = "F1F5F9"
			}
			if bg != "" {
				x.f(`<w:shd w:val="clear" w:color="auto" w:fill="%s"/>`, bg)
			}
			v := anchor.valign
			if v == "middle" {
				v = "center"
			}
			if ltOneOf(v, "top center bottom") {
				x.f(`<w:vAlign w:val="%s"/>`, v)
			}
			x.raw("</w:tcPr>")
			runs := anchor.runs
			if a.r != r {
				runs = nil
			}
			d.paragraph(runs, wordPara{align: anchor.align}, anchor.header)
			x.raw("</w:tc>")
			c += span
		}
		x.raw("</w:tr>")
	}
	x.raw("</w:tbl>")
}

type excelStyle struct {
	bold              bool
	bg, align, valign string
}
type excelStyles struct {
	items []excelStyle
	index map[excelStyle]int
}

func (s *excelStyles) id(v excelStyle) int {
	if i, ok := s.index[v]; ok {
		return i
	}
	i := len(s.items)
	s.index[v] = i
	s.items = append(s.items, v)
	return i
}
func excelCol(n int) string {
	var s string
	for n++; n > 0; n = (n - 1) / 26 {
		s = string(rune('A'+(n-1)%26)) + s
	}
	return s
}
func excelRef(r, c int) string { return excelCol(c) + strconv.Itoa(r+1) }
func excelString(s string) string {
	// Excel's hard cell limit is 32,767 UTF-16 code units. Preserve as much
	// as possible; full source remains available in Word/TXT/MD.
	n, limit := 0, 0
	for i, r := range s {
		n++
		if r > 0xffff {
			n++
		}
		if n > 32767 {
			return s[:limit] + "…"
		}
		if n <= 32766 {
			limit = i + len(string(r))
		}
	}
	return s
}
func excelCell(x *exportXML, r, c, style int, s string) {
	x.f(`<c r="%s" s="%d" t="inlineStr"><is><t xml:space="preserve">`, excelRef(r, c), style)
	x.text(excelString(s))
	x.raw("</t></is></c>")
}
func excelTableStyle(c exportCell) excelStyle {
	bg := exportCellBgs[c.bg]
	if bg == "" && c.header {
		bg = "F1F5F9"
	}
	align := c.align
	if !ltOneOf(align, "left center right") {
		align = "left"
	}
	v := c.valign
	if v == "middle" {
		v = "center"
	}
	if !ltOneOf(v, "top center bottom") {
		v = "top"
	}
	return excelStyle{c.header, bg, align, v}
}
func excelSheetStart(x *exportXML, widths []float64) {
	x.f(`<worksheet xmlns="%s"><sheetFormatPr defaultRowHeight="18"/><cols>`, sheetNS)
	for i, w := range widths {
		x.f(`<col min="%d" max="%d" width="%.2f" customWidth="1"/>`, i+1, i+1, w)
	}
	x.raw("</cols><sheetData>")
}
func excelTable(x *exportXML, t *exportTable, s *excelStyles) {
	widths := make([]float64, len(t.widths))
	for i, w := range t.widths {
		if w > 0 {
			widths[i] = max(10, min(60, float64(w)/7.5))
		} else {
			n := 10
			for _, row := range t.cells {
				for _, line := range strings.Split(exportRunText(row[i].runs), "\n") {
					n = max(n, len([]rune(line))+2)
				}
			}
			widths[i] = float64(min(60, n))
		}
	}
	excelSheetStart(x, widths)
	var merges []string
	for r, row := range t.cells {
		x.f(`<row r="%d"`, r+1)
		if t.heights[r] > 0 {
			x.f(` ht="%.2f" customHeight="1"`, max(18, min(300, float64(t.heights[r])*0.75)))
		}
		x.raw(">")
		for c, cell := range row {
			a := cell.anchor
			anchor := t.cells[a.r][a.c]
			value := ""
			if a.r == r && a.c == c {
				value = exportRunText(cell.runs)
				if cell.rows > 1 || cell.cols > 1 {
					merges = append(merges, excelRef(r, c)+":"+excelRef(r+cell.rows-1, c+cell.cols-1))
				}
			}
			excelCell(x, r, c, s.id(excelTableStyle(anchor)), value)
		}
		x.raw("</row>")
	}
	x.raw("</sheetData>")
	if len(merges) > 0 {
		x.f(`<mergeCells count="%d">`, len(merges))
		for _, m := range merges {
			x.f(`<mergeCell ref="%s"/>`, m)
		}
		x.raw("</mergeCells>")
	}
	x.raw("</worksheet>")
}

type excelBlockRow struct{ label, text string }

func excelBlockRows(blocks []exportBlock, indent string) []excelBlockRow {
	var rows []excelBlockRow
	for _, b := range blocks {
		label, value := "본문", exportRunText(b.runs)
		switch b.kind {
		case "heading":
			label = "제목 " + strconv.Itoa(b.level)
		case "code":
			label = "코드"
		case "quote":
			label = "인용"
		case "rule":
			value = "---"
		case "note":
			label = exportNoteLabels[b.label]
		case "toggle":
			label, value = "토글", b.label
		case "list":
			label, value = "목록", b.prefix
		case "align":
			rows = append(rows, excelBlockRows(b.children, indent)...)
			continue
		}
		if len(b.children) > 0 {
			var buf strings.Builder
			_ = exportTextBlocks(&buf, b.children, indent)
			if value != "" {
				value += "\n"
			}
			value += strings.TrimRight(buf.String(), "\n")
		}
		rows = append(rows, excelBlockRow{label, indent + value})
	}
	return rows
}
func excelDocumentSheet(x *exportXML, p wikiPage, blocks []exportBlock, s *excelStyles) {
	excelSheetStart(x, []float64{16, 88})
	head := s.id(excelStyle{true, "F1F5F9", "left", "top"})
	normal := s.id(excelStyle{false, "", "left", "top"})
	rows := [][]string{{p.Title}, {exportMeta(p)}, {}, {"구분", "내용"}}
	for i, row := range rows {
		x.f(`<row r="%d">`, i+1)
		for j, v := range row {
			style := normal
			if i == 0 || i == 3 {
				style = head
			}
			excelCell(x, i, j, style, v)
		}
		x.raw("</row>")
	}
	for i, row := range excelBlockRows(blocks, "") {
		r := i + 4
		x.f(`<row r="%d">`, r+1)
		excelCell(x, r, 0, normal, row.label)
		excelCell(x, r, 1, normal, row.text)
		x.raw("</row>")
	}
	x.raw(`</sheetData><mergeCells count="2"><mergeCell ref="A1:B1"/><mergeCell ref="A2:B2"/></mergeCells></worksheet>`)
}

var excelFills = []string{"", "F1F5F9", "D7F1EC", "FEF3C7", "FEE2E2", "DBEAFE", "E5E7EB"}

func excelStylesXML(x *exportXML, s *excelStyles) {
	x.f(`<styleSheet xmlns="%s"><fonts count="2">`, sheetNS)
	for i := 0; i < 2; i++ {
		x.raw("<font>")
		if i > 0 {
			x.raw("<b/>")
		}
		x.raw(`<sz val="11"/><name val="Malgun Gothic"/><family val="2"/></font>`)
	}
	x.f(`</fonts><fills count="%d"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>`, len(excelFills)+1)
	for _, v := range excelFills[1:] {
		x.f(`<fill><patternFill patternType="solid"><fgColor rgb="FF%s"/><bgColor indexed="64"/></patternFill></fill>`, v)
	}
	x.raw(`</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>`)
	for _, edge := range []string{"left", "right", "top", "bottom"} {
		x.f(`<%s style="thin"><color rgb="FFCBD5E1"/></%s>`, edge, edge)
	}
	x.raw(`<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`)
	x.f(`<cellXfs count="%d">`, len(s.items))
	for i, v := range s.items {
		font, fill, border := 0, 0, 1
		if v.bold {
			font = 1
		}
		if i == 0 {
			border = 0
		}
		for k, val := range excelFills {
			if k != 0 && val == v.bg {
				fill = k + 1
			}
		}
		a, b := v.align, v.valign
		if a == "" {
			a = "left"
		}
		if b == "" {
			b = "top"
		}
		x.f(`<xf numFmtId="0" fontId="%d" fillId="%d" borderId="%d" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="%s" vertical="%s" wrapText="1"/></xf>`, font, fill, border, a, b)
	}
	x.raw(`</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`)
}
func exportExcel(dst io.Writer, budget *exportBudget, p wikiPage, blocks []exportBlock) error {
	var tables []*exportTable
	var collect func([]exportBlock)
	collect = func(bs []exportBlock) {
		for _, b := range bs {
			if b.table != nil {
				tables = append(tables, b.table)
			}
			collect(b.children)
		}
	}
	collect(blocks)
	z := zip.NewWriter(dst)
	pack := exportPackage{z, budget, p.Updated}
	defer z.Close()
	count := max(1, len(tables))
	if e := pack.part("[Content_Types].xml", func(x *exportXML) {
		x.contentTypesStart()
		x.override("xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml")
		x.override("xl/styles.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml")
		for i := 1; i <= count; i++ {
			x.override(fmt.Sprintf("xl/worksheets/sheet%d.xml", i), "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml")
		}
		x.raw("</Types>")
	}); e != nil {
		return e
	}
	if e := pack.rootRel("xl/workbook.xml"); e != nil {
		return e
	}
	if e := pack.part("xl/workbook.xml", func(x *exportXML) {
		x.f(`<workbook xmlns="%s" xmlns:r="%s"><sheets>`, sheetNS, strings.TrimSuffix(officeRel, "/"))
		for i := 1; i <= count; i++ {
			name := "문서"
			if len(tables) > 0 {
				name = fmt.Sprintf("표 %d", i)
			}
			x.f(`<sheet name="%s" sheetId="%d" r:id="rId%d"/>`, name, i, i)
		}
		x.raw("</sheets></workbook>")
	}); e != nil {
		return e
	}
	if e := pack.part("xl/_rels/workbook.xml.rels", func(x *exportXML) {
		x.f(`<Relationships xmlns="%s"><Relationship Id="rIdStyles" Type="%sstyles" Target="styles.xml"/>`, relNS, officeRel)
		for i := 1; i <= count; i++ {
			x.f(`<Relationship Id="rId%d" Type="%sworksheet" Target="worksheets/sheet%d.xml"/>`, i, officeRel, i)
		}
		x.raw("</Relationships>")
	}); e != nil {
		return e
	}
	styles := &excelStyles{index: map[excelStyle]int{}}
	styles.id(excelStyle{})
	for i := 1; i <= count; i++ {
		if e := pack.part(fmt.Sprintf("xl/worksheets/sheet%d.xml", i), func(x *exportXML) {
			if len(tables) == 0 {
				excelDocumentSheet(x, p, blocks, styles)
			} else {
				excelTable(x, tables[i-1], styles)
			}
		}); e != nil {
			return e
		}
	}
	if e := pack.part("xl/styles.xml", func(x *exportXML) { excelStylesXML(x, styles) }); e != nil {
		return e
	}
	return z.Close()
}
