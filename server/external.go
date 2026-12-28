package main

import (
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"localmessenger/trust"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

func internalIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip == netip.MustParseAddr("127.0.0.1") || ip == netip.IPv6Loopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}
func source(addr string) (netip.Addr, bool) {
	ap, e := netip.ParseAddrPort(addr)
	if e != nil {
		return netip.Addr{}, false
	}
	ip := ap.Addr().WithZone("").Unmap()
	return ip, ip.IsGlobalUnicast() || ip.IsLoopback() || ip.IsLinkLocalUnicast()
}
func internalLeaf(c *x509.Certificate) bool {
	host, _ := os.Hostname()
	for _, n := range c.DNSNames {
		if !strings.EqualFold(n, host) && n != "localhost" {
			return false
		}
	}
	for _, v := range c.IPAddresses {
		ip, ok := netip.AddrFromSlice(v)
		if !ok || !internalIP(ip) {
			return false
		}
	}
	return true
}

var label = regexp.MustCompile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")

func externalHost(v string) bool {
	if ip, e := netip.ParseAddr(v); e == nil {
		return ip.Zone() == "" && !ip.Is4In6() && ip.IsGlobalUnicast() && !ip.IsPrivate()
	}
	parts := strings.Split(strings.ToLower(v), ".")
	if len(parts) < 2 || len(v) > 253 || parts[len(parts)-1] == "localhost" || strings.Trim(parts[len(parts)-1], "0123456789") == "" {
		return false
	}
	for _, p := range parts {
		if !label.MatchString(p) {
			return false
		}
	}
	return true
}
func (s settings) validExternal() error {
	if !s.External {
		return nil
	}
	if len(s.Hosts) == 0 || len(s.Hosts) > 64 {
		return errors.New("외부 도메인 또는 공인 IP를 1~64개 입력하세요")
	}
	for _, v := range s.Hosts {
		if !externalHost(v) {
			return fmt.Errorf("외부 주소 형식 오류: %q (프로토콜·포트 제외)", v)
		}
	}
	if (s.CertPath == "") != (s.KeyPath == "") {
		return errors.New("인증서와 개인 키 경로를 함께 지정하세요")
	}
	return nil
}
func (s settings) customPair(dir string) (tls.Certificate, error) {
	path := func(v string) string {
		if filepath.IsAbs(v) {
			return v
		}
		return filepath.Join(dir, v)
	}
	p, e := tls.LoadX509KeyPair(path(s.CertPath), path(s.KeyPath))
	if e != nil {
		return p, fmt.Errorf("외부 인증서와 키 로드 실패: %w", e)
	}
	return p, s.checkLeaf(p.Leaf)
}
func (s settings) checkLeaf(c *x509.Certificate) error {
	now := time.Now()
	if c.IsCA || now.Before(c.NotBefore) || now.After(c.NotAfter) || !slices.Contains(c.ExtKeyUsage, x509.ExtKeyUsageServerAuth) {
		return errors.New("외부 인증서의 유효기간과 서버 인증 용도를 확인하세요")
	}
	for _, host := range s.Hosts {
		if e := c.VerifyHostname(host); e != nil {
			return fmt.Errorf("외부 호스트 SAN 불일치: %w", e)
		}
	}
	return nil
}

type endpoints struct {
	inside, outside tls.Certificate
	hosts           []string
}

func endpointsFor(dir string, s settings) (endpoints, error) {
	var ep endpoints
	if e := s.validExternal(); e != nil {
		return ep, e
	}
	in, e := certificate(dir)
	if e != nil {
		return ep, e
	}
	ep.inside = in
	if !s.External {
		return ep, nil
	}
	for _, name := range s.Hosts {
		ep.hosts = append(ep.hosts, canonical(name))
	}
	slices.Sort(ep.hosts)
	ep.hosts = slices.Compact(ep.hosts)
	if s.CertPath != "" {
		ep.outside, e = s.customPair(dir)
	} else {
		sum := sha256.Sum256([]byte(strings.Join(ep.hosts, "\n")))
		ep.outside, e = generatedPair(filepath.Join(dir, "certs", fmt.Sprintf("external-%x", sum[:16])), ep.hosts)
		if e == nil {
			e = s.checkLeaf(ep.outside.Leaf)
		}
	}
	return ep, e
}
func canonical(host string) string {
	if ip, e := netip.ParseAddr(host); e == nil {
		return ip.String()
	}
	return strings.ToLower(host)
}
func (ep endpoints) outsideHost(host string) bool { return slices.Contains(ep.hosts, canonical(host)) }
func (ep endpoints) tlsConfig() *tls.Config {
	return &tls.Config{MinVersion: tls.VersionTLS13, GetCertificate: func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
		if len(ep.hosts) > 0 {
			if ep.outsideHost(hello.ServerName) {
				return &ep.outside, nil
			}
			// Literal IP clients omit SNI. NAT may rewrite the destination only.
			if hello.ServerName == "" {
				for _, a := range []net.Addr{hello.Conn.RemoteAddr(), hello.Conn.LocalAddr()} {
					if ip, ok := source(a.String()); ok && !internalIP(ip) {
						return &ep.outside, nil
					}
				}
			}
		}
		return &ep.inside, nil
	}}
}
func (ep endpoints) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip, ok := source(r.RemoteAddr)
		if !ok || (!internalIP(ip) && len(ep.hosts) == 0) {
			reject(w, 403, "내부망에서만 접속할 수 있습니다")
			return
		}
		u := *r.URL
		u.Host = r.Host
		host := u.Hostname()
		leaf := ep.inside.Leaf
		if ep.outsideHost(host) {
			leaf = ep.outside.Leaf
		} else if !internalIP(ip) {
			reject(w, 403, "허용되지 않은 외부 주소입니다")
			return
		}
		if host == "" || strings.Contains(r.Host, "@") || leaf.VerifyHostname(host) != nil {
			reject(w, 403, "접속 주소 오류")
			return
		}
		if r.URL.Path == "/api/v1/auth/me" {
			w.Header().Set("X-LanTalk-Fingerprint", trust.Fingerprint(leaf))
		}
		next.ServeHTTP(w, r)
	})
}
func (ep endpoints) info(addr string) string {
	info := "내부망\r\n" + access(addr, ep.inside.Leaf)
	if len(ep.hosts) == 0 {
		return info + "\r\n외부망 OFF"
	}
	_, port, _ := net.SplitHostPort(addr)
	info += "\r\n외부망 ON · 긴 비밀번호 사용을 권장합니다"
	for _, h := range ep.hosts {
		info += "\r\nhttps://" + net.JoinHostPort(h, port)
	}
	return info + "\r\n외부 SHA-256  " + groupFingerprint(trust.Fingerprint(ep.outside.Leaf))
}
