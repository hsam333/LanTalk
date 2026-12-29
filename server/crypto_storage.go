package main

import (
	"bufio"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"modernc.org/sqlite"
)

const (
	storageMagic   = "LTENC1"
	textEnvelope   = "LTENC1:"
	fileChunkSize  = 65536
	fileHeaderSize = 32
	fileTagSize    = 16
	storageKeyName = "storage.key"
)

var storageKeyError = errors.New("저장소 암호화 키(data/storage.key)가 손상되었거나 형식이 올바르지 않습니다.")

type storageCrypto struct {
	file, text cipher.AEAD
	linkKey    [32]byte
}

func deriveStorageCrypto(master []byte) (*storageCrypto, error) {
	if len(master) != 32 {
		return nil, storageKeyError
	}
	derive := func(domain string) [32]byte { return sha256.Sum256(append([]byte(domain+"\x00"), master...)) }
	fk, dk := derive("lantalk-file-v1"), derive("lantalk-db-v1")
	f, _ := aes.NewCipher(fk[:])
	d, _ := aes.NewCipher(dk[:])
	fa, e := cipher.NewGCM(f)
	if e != nil {
		return nil, e
	}
	da, e := cipher.NewGCM(d)
	if e != nil {
		return nil, e
	}
	return &storageCrypto{file: fa, text: da, linkKey: derive("lantalk-link-v1")}, nil
}

// Called with the production data-directory lock held. Never replace an
// existing key (including a corrupt one); loss of a v12 key is fatal.
func openStorageCrypto(dir string) (*storageCrypto, error) {
	path := filepath.Join(dir, storageKeyName)
	info, e := os.Lstat(path)
	if e == nil {
		if !info.Mode().IsRegular() || info.Size() != 32 {
			return nil, storageKeyError
		}
		key, e := os.ReadFile(path)
		if e != nil {
			return nil, fmt.Errorf("%w: %v", storageKeyError, e)
		}
		defer clear(key)
		return deriveStorageCrypto(key)
	}
	if !os.IsNotExist(e) {
		return nil, fmt.Errorf("%w: %v", storageKeyError, e)
	}
	// An encrypted DB must not silently receive a replacement key.
	dbPath := filepath.Join(dir, "messenger.db")
	if st, e := os.Stat(dbPath); e == nil && st.Size() > 0 {
		abs, e := filepath.Abs(dbPath)
		if e != nil {
			return nil, e
		}
		u := url.URL{Scheme: "file", Path: "/" + filepath.ToSlash(abs), RawQuery: "mode=ro"}
		db, e := sql.Open("sqlite", u.String())
		if e != nil {
			return nil, e
		}
		var version int
		e = db.QueryRow("pragma user_version").Scan(&version)
		db.Close()
		if e != nil {
			return nil, e
		}
		if version >= 12 {
			return nil, storageKeyError
		}
	} else if e != nil && !os.IsNotExist(e) {
		return nil, e
	}
	for _, sub := range []string{"files", "thumbs"} {
		entries, e := os.ReadDir(filepath.Join(dir, sub))
		if os.IsNotExist(e) {
			continue
		}
		if e != nil {
			return nil, e
		}
		for _, entry := range entries {
			if !entry.Type().IsRegular() {
				continue
			}
			f, e := os.Open(filepath.Join(dir, sub, entry.Name()))
			if e != nil {
				return nil, e
			}
			var magic [6]byte
			_, e = io.ReadFull(f, magic[:])
			f.Close()
			if e == nil && string(magic[:]) == storageMagic {
				return nil, storageKeyError
			}
			if e != nil && !errors.Is(e, io.EOF) && !errors.Is(e, io.ErrUnexpectedEOF) {
				return nil, e
			}
		}
	}
	if e = os.MkdirAll(dir, 0700); e != nil {
		return nil, e
	}
	master := make([]byte, 32)
	defer clear(master)
	if _, e = rand.Read(master); e != nil {
		return nil, e
	}
	f, e := os.CreateTemp(dir, ".lt-key-")
	if e != nil {
		return nil, e
	}
	defer os.Remove(f.Name())
	if _, e = f.Write(master); e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil {
		return nil, e
	}
	if ce != nil {
		return nil, ce
	}
	if _, e = os.Lstat(path); !os.IsNotExist(e) {
		return nil, storageKeyError
	}
	if e = os.Rename(f.Name(), path); e != nil {
		return nil, e
	}
	return deriveStorageCrypto(master)
}
func (c *storageCrypto) encText(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	nonce := make([]byte, c.text.NonceSize())
	if _, e := rand.Read(nonce); e != nil {
		return "", e
	}
	return textEnvelope + base64.RawStdEncoding.EncodeToString(c.text.Seal(nonce, nonce, []byte(plain), nil)), nil
}
func (c *storageCrypto) decText(stored string) (string, error) {
	if !strings.HasPrefix(stored, textEnvelope) {
		return stored, nil
	}
	raw, e := base64.RawStdEncoding.DecodeString(strings.TrimPrefix(stored, textEnvelope))
	if e != nil || len(raw) < c.text.NonceSize()+c.text.Overhead() {
		return "", errors.New("저장소 암호문 형식 오류")
	}
	plain, e := c.text.Open(nil, raw[:c.text.NonceSize()], raw[c.text.NonceSize():], nil)
	if e != nil {
		return "", errors.New("저장소 암호문 인증 실패")
	}
	return string(plain), nil
}
func (c *storageCrypto) linkToken(title string) string {
	h := hmac.New(sha256.New, c.linkKey[:])
	h.Write([]byte("wiki-link\x00" + wikiText(title)))
	return "LTHMAC1:" + hex.EncodeToString(h.Sum(nil))
}

type storageConnector struct {
	driver *sqlite.Driver
	dsn    string
}

func (c storageConnector) Connect(ctx context.Context) (driver.Conn, error) {
	if e := ctx.Err(); e != nil {
		return nil, e
	}
	return c.driver.Open(c.dsn)
}
func (c storageConnector) Driver() driver.Driver { return c.driver }

// Each DB has its own private driver and AES keys. These Go scalar functions
// are called by explicit SQL expressions; keys never enter SQL or disk.
// Temporary SQL work (including sort/JSON aggregation) is memory-only.
func (c *storageCrypto) openDB(dsn string) (*sql.DB, error) {
	d := &sqlite.Driver{}
	funcs := []struct {
		name          string
		fn            func(string) (string, error)
		deterministic bool
	}{
		{"lt_enc", c.encText, false},
		{"lt_dec", c.decText, true},
		{"lt_link", func(s string) (string, error) { return c.linkToken(s), nil }, true},
	}
	for _, f := range funcs {
		fn := f.fn
		impl := &sqlite.FunctionImpl{NArgs: 1, Deterministic: f.deterministic, Scalar: func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
			if args[0] == nil {
				return nil, nil
			}
			s, ok := args[0].(string)
			if !ok {
				return nil, errors.New("invalid storage text")
			}
			return fn(s)
		}}
		if e := d.RegisterFunction(f.name, impl); e != nil {
			return nil, e
		}
	}
	return sql.OpenDB(storageConnector{d, dsn}), nil
}

var encryptedColumns = []struct {
	table   string
	columns []string
}{
	{"posts", []string{"message", "search_text_nfc"}},
	{"channels", []string{"name", "description"}},
	{"file_infos", []string{"original_name_nfc", "archived_origin_name"}},
	{"schedules", []string{"title", "memo"}},
	{"wiki_pages", []string{"title", "content", "search_text", "tags_json"}},
	{"wiki_revisions", []string{"title", "content", "tags_json", "summary"}},
	{"wiki_templates", []string{"name", "description", "title_template", "content", "tags_json"}},
	{"custom_holidays", []string{"name"}},
}

func migrateEncryptedColumns(tx *sql.Tx) error {
	// v11 had no encrypted writes. Encrypt even a literal user-entered
	// LTENC1: prefix; the transaction is all-or-nothing.
	for _, t := range encryptedColumns {
		var sets []string
		for _, col := range t.columns {
			sets = append(sets, col+"=lt_enc("+col+")")
		}
		if _, e := tx.Exec("update " + t.table + " set " + strings.Join(sets, ",")); e != nil {
			return fmt.Errorf("%s encryption: %w", t.table, e)
		}
	}
	if _, e := tx.Exec("create temp table lt_migrated_links(page_id TEXT,target_title TEXT,PRIMARY KEY(page_id,target_title)) WITHOUT ROWID"); e != nil {
		return e
	}
	if _, e := tx.Exec("insert or ignore into lt_migrated_links select page_id,lt_link(target_title) from wiki_page_links"); e != nil {
		return e
	}
	if _, e := tx.Exec("delete from wiki_page_links; insert into wiki_page_links select page_id,target_title from lt_migrated_links; drop table lt_migrated_links"); e != nil {
		return e
	}
	return nil
}

func chunkNonce(base []byte, i uint64) [12]byte {
	var nonce [12]byte
	copy(nonce[:], base)
	binary.BigEndian.PutUint64(nonce[4:], binary.BigEndian.Uint64(nonce[4:])^i)
	return nonce
}
func chunkAAD(i uint64, final bool) [9]byte {
	var aad [9]byte
	binary.BigEndian.PutUint64(aad[:8], i)
	if final {
		aad[8] = 1
	}
	return aad
}
func chunkCount(n int64) int64 { return (n + fileChunkSize - 1) / fileChunkSize }

// The final size is not known for chunked HTTP uploads. Start with a header,
// read one chunk plus a single-byte lookahead, then rewrite only the size.
func (c *storageCrypto) encryptStream(dst io.WriteSeeker, src io.Reader, limit int64) (int64, error) {
	var header [fileHeaderSize]byte
	copy(header[:6], storageMagic)
	binary.BigEndian.PutUint16(header[6:8], fileChunkSize/1024)
	if _, e := rand.Read(header[16:28]); e != nil {
		return 0, e
	}
	if _, e := dst.Write(header[:]); e != nil {
		return 0, e
	}
	br := bufio.NewReaderSize(src, fileChunkSize)
	buf := make([]byte, fileChunkSize)
	sealed := make([]byte, 0, fileChunkSize+fileTagSize)
	var total int64
	for i := uint64(0); ; i++ {
		n, e := io.ReadFull(br, buf)
		if e == io.EOF && n == 0 {
			break
		}
		if e != nil && e != io.ErrUnexpectedEOF {
			return total, e
		}
		final := e == io.ErrUnexpectedEOF
		if !final {
			_, peekErr := br.Peek(1)
			if peekErr == io.EOF {
				final = true
			} else if peekErr != nil {
				return total, peekErr
			}
		}
		total += int64(n)
		if total > limit || total > fileLimit {
			return total, errors.New("storage size limit")
		}
		nonce, aad := chunkNonce(header[16:28], i), chunkAAD(i, final)
		sealed = c.file.Seal(sealed[:0], nonce[:], buf[:n], aad[:])
		if _, e = dst.Write(sealed); e != nil {
			return total, e
		}
		if final {
			break
		}
	}
	binary.BigEndian.PutUint64(header[8:16], uint64(total))
	if _, e := dst.Seek(0, io.SeekStart); e != nil {
		return total, e
	}
	if _, e := dst.Write(header[:]); e != nil {
		return total, e
	}
	return total, nil
}

type storedFile interface {
	io.ReadSeeker
	io.Closer
	Size() int64
	Stat() (os.FileInfo, error)
}
type plainStoredFile struct {
	*os.File
	size int64
}

func (f *plainStoredFile) Size() int64 { return f.size }

type encryptedFileReader struct {
	f             *os.File
	aead          cipher.AEAD
	base          [12]byte
	size, pos     int64
	cached        int64
	plain, sealed []byte
}

func (f *encryptedFileReader) Size() int64                { return f.size }
func (f *encryptedFileReader) Stat() (os.FileInfo, error) { return f.f.Stat() }
func (f *encryptedFileReader) Close() error               { return f.f.Close() }
func (f *encryptedFileReader) Seek(off int64, whence int) (int64, error) {
	var base int64
	switch whence {
	case io.SeekStart:
	case io.SeekCurrent:
		base = f.pos
	case io.SeekEnd:
		base = f.size
	default:
		return f.pos, errors.New("invalid seek")
	}
	if off > 0 && base > math.MaxInt64-off || off < 0 && off < -base {
		return f.pos, errors.New("invalid seek")
	}
	f.pos = base + off
	return f.pos, nil
}
func (f *encryptedFileReader) load(i int64) error {
	if f.cached == i {
		return nil
	}
	length := min(int64(fileChunkSize), f.size-i*fileChunkSize)
	f.sealed = f.sealed[:length+fileTagSize]
	if _, e := f.f.ReadAt(f.sealed, fileHeaderSize+i*(fileChunkSize+fileTagSize)); e != nil {
		return e
	}
	nonce, aad := chunkNonce(f.base[:], uint64(i)), chunkAAD(uint64(i), i == chunkCount(f.size)-1)
	// A failed Open may destroy the destination, so invalidate the cache first.
	f.cached = -1
	plain, e := f.aead.Open(f.plain[:0], nonce[:], f.sealed, aad[:])
	if e != nil {
		return errors.New("첨부 파일 암호문 인증 실패")
	}
	f.plain = plain
	f.cached = i
	return nil
}
func (f *encryptedFileReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if f.pos >= f.size {
		return 0, io.EOF
	}
	n := 0
	for len(p) > 0 && f.pos < f.size {
		i := f.pos / fileChunkSize
		if e := f.load(i); e != nil {
			return n, e
		}
		k := copy(p, f.plain[f.pos%fileChunkSize:])
		n += k
		p = p[k:]
		f.pos += int64(k)
	}
	return n, nil
}
func (c *storageCrypto) openStoredFile(path string) (storedFile, error) {
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	ok := false
	defer func() {
		if !ok {
			f.Close()
		}
	}()
	st, e := f.Stat()
	if e != nil {
		return nil, e
	}
	if !st.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	var h [fileHeaderSize]byte
	n, e := io.ReadFull(f, h[:6])
	if e != nil && e != io.EOF && e != io.ErrUnexpectedEOF {
		return nil, e
	}
	if n != 6 || string(h[:6]) != storageMagic {
		if _, e = f.Seek(0, io.SeekStart); e != nil {
			return nil, e
		}
		ok = true
		return &plainStoredFile{f, st.Size()}, nil
	}
	if _, e = io.ReadFull(f, h[6:]); e != nil {
		return nil, e
	}
	size := binary.BigEndian.Uint64(h[8:16])
	if binary.BigEndian.Uint16(h[6:8]) != fileChunkSize/1024 || size > uint64(fileLimit) || binary.BigEndian.Uint32(h[28:]) != 0 {
		return nil, errors.New("invalid encrypted file header")
	}
	length := int64(size)
	if st.Size() != fileHeaderSize+length+chunkCount(length)*fileTagSize {
		return nil, errors.New("invalid encrypted file length")
	}
	r := &encryptedFileReader{f: f, aead: c.file, size: length, cached: -1, plain: make([]byte, 0, fileChunkSize), sealed: make([]byte, fileChunkSize+fileTagSize)}
	copy(r.base[:], h[16:28])
	ok = true
	return r, nil
}
func (c *storageCrypto) writeEncryptedFile(path string, src io.Reader) (int64, error) {
	out, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return 0, e
	}
	n, e := c.encryptStream(out, src, fileLimit)
	if e == nil {
		e = out.Sync()
	}
	ce := out.Close()
	if e == nil {
		e = ce
	}
	if e != nil {
		os.Remove(path)
	}
	return n, e
}

type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if e := r.ctx.Err(); e != nil {
		return 0, e
	}
	return r.r.Read(p)
}

// A ciphertext copy is byte-identical; a legacy source is encrypted as it is
// copied. Neither path ever writes plaintext into the destination.
func (c *storageCrypto) copyStoredFile(ctx context.Context, src, dst string) error {
	in, e := c.openStoredFile(src)
	if e != nil {
		return e
	}
	defer in.Close()
	if enc, ok := in.(*encryptedFileReader); ok {
		if _, e = enc.f.Seek(0, io.SeekStart); e != nil {
			return e
		}
		out, e := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return e
		}
		_, e = io.Copy(out, contextReader{ctx, enc.f})
		if e == nil {
			e = out.Sync()
		}
		ce := out.Close()
		if e == nil {
			e = ce
		}
		if e != nil {
			os.Remove(dst)
		}
		return e
	}
	_, e = c.writeEncryptedFile(dst, contextReader{ctx, in})
	return e
}

func (c *storageCrypto) migrateFiles(dir string) error {
	for _, sub := range []string{"files", "thumbs"} {
		folder := filepath.Join(dir, sub)
		entries, e := os.ReadDir(folder)
		if e != nil {
			return e
		}
		for _, entry := range entries {
			if !entry.Type().IsRegular() {
				continue
			}
			path := filepath.Join(folder, entry.Name())
			if strings.HasPrefix(entry.Name(), ".lt-file-") {
				if e = os.Remove(path); e != nil {
					return e
				}
				continue
			}
			if e = c.migrateFile(path); e != nil {
				return fmt.Errorf("attachment migration %s: %w", entry.Name(), e)
			}
		}
	}
	return nil
}
func (c *storageCrypto) migrateFile(path string) error {
	in, e := c.openStoredFile(path)
	if e != nil {
		return e
	}
	if _, ok := in.(*encryptedFileReader); ok {
		return in.Close()
	}
	temp, e := os.CreateTemp(filepath.Dir(path), ".lt-file-")
	if e != nil {
		in.Close()
		return e
	}
	defer os.Remove(temp.Name())
	_, e = c.encryptStream(temp, in, fileLimit)
	in.Close()
	if e == nil {
		e = temp.Sync()
	}
	ce := temp.Close()
	if e == nil {
		e = ce
	}
	if e != nil {
		return e
	}
	return os.Rename(temp.Name(), path)
}
