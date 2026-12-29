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
func localInterfacePrefixes(subnetsOnly bool) []netip.Prefix {
	var prefixes []netip.Prefix
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			n, ok := addr.(*net.IPNet)
			if !ok {
				continue
			}
			ip, ok := netip.AddrFromSlice(n.IP)
			if !ok {
				continue
			}
			ip = ip.Unmap()
			if !ip.IsGlobalUnicast() && !ip.IsLinkLocalUnicast() {
				continue
			}
			ones, bits := n.Mask.Size()
			if bits != ip.BitLen() {
				continue
			}
			if subnetsOnly && (ones == 0 || ones == bits ||
				(ip.Is4() && (ones >= 31 || iface.Flags&net.FlagBroadcast == 0))) {
				continue
			}
			prefixes = append(prefixes, netip.PrefixFrom(ip, ones))
		}
	}
	return prefixes
}

func localSubnets() []netip.Prefix { return localInterfacePrefixes(true) }

var localPrefixes = localSubnets

func localCertificateIPs(prefixes []netip.Prefix) []netip.Addr {
	var ips []netip.Addr
	// Point-to-point and host-mask addresses can be SANs without authorizing a subnet.
	for _, list := range [][]netip.Prefix{prefixes, localInterfacePrefixes(false)} {
		for _, p := range list {
			ips = append(ips, p.Addr())
		}
	}
	slices.SortFunc(ips, netip.Addr.Compare)
	return slices.Compact(ips)
}

func containsIP(prefixes []netip.Prefix, ip netip.Addr) bool {
	return slices.ContainsFunc(prefixes, func(p netip.Prefix) bool { return p.Contains(ip) })
}

func internalLeaf(c *x509.Certificate, allowed ...netip.Prefix) bool {
	local := localPrefixes()
	return validInternalLeaf(c, local, localCertificateIPs(local), allowed)
}

func validInternalLeaf(c *x509.Certificate, local []netip.Prefix, assigned []netip.Addr, allowed []netip.Prefix) bool {
	host, _ := os.Hostname()
	for _, n := range c.DNSNames {
		if !strings.EqualFold(n, host) && n != "localhost" {
			return false
		}
	}
	for _, v := range c.IPAddresses {
		ip, ok := netip.AddrFromSlice(v)
		ip = ip.Unmap()
		if !ok || !(internalIP(ip) || containsIP(local, ip) || containsIP(allowed, ip) || slices.Contains(assigned, ip)) {
			return false
		}
	}
	return true
}

func (s settings) validInternal() ([]netip.Prefix, error) {
	if len(s.InternalCIDRs) > 64 {
		return nil, errors.New("추가 내부망 대역은 최대 64개입니다")
	}
	var prefixes []netip.Prefix
	for _, v := range s.InternalCIDRs {
		p, e := netip.ParsePrefix(v)
		if e != nil || p.Bits() <= 0 || p.Addr().Zone() != "" || (p.Addr().Is4In6() && p.Bits() <= 96) {
			return nil, fmt.Errorf("추가 내부망 CIDR 형식 오류: %q", v)
		}
		if p.Addr().Is4In6() {
			p = netip.PrefixFrom(p.Addr().Unmap(), p.Bits()-96)
		}
		prefixes = append(prefixes, p.Masked())
	}
	return prefixes, nil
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
	internalCIDRs   []netip.Prefix
}

func (ep endpoints) isInternal(ip netip.Addr) bool {
	ip = ip.WithZone("").Unmap()
	return internalIP(ip) || containsIP(ep.internalCIDRs, ip) || containsIP(localPrefixes(), ip)
}

func endpointsFor(dir string, s settings) (endpoints, error) {
	var ep endpoints
	if e := s.validExternal(); e != nil {
		return ep, e
	}
	prefixes, e := s.validInternal()
	if e != nil {
		return ep, e
	}
	ep.internalCIDRs = prefixes
	in, e := certificate(dir, prefixes...)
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
					if ip, ok := source(a.String()); ok && !ep.isInternal(ip) {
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
		internal := ok && ep.isInternal(ip)
		if !ok || (!internal && len(ep.hosts) == 0) {
			reject(w, 403, "내부망에서만 접속할 수 있습니다")
			return
		}
		u := *r.URL
		u.Host = r.Host
		host := u.Hostname()
		leaf := ep.inside.Leaf
		if ep.outsideHost(host) {
			leaf = ep.outside.Leaf
		} else if !internal {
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
func (ep endpoints) certificateWarning() string {
	var missing []string
	for _, ip := range localCertificateIPs(localPrefixes()) {
		if ip.Is4() && ep.inside.Leaf.VerifyHostname(ip.String()) != nil {
			missing = append(missing, ip.String())
		}
	}
	if len(missing) > 0 {
		return "안내: 현재 PC IP(" + strings.Join(missing, ", ") + ")가 기존 인증서에 없어 해당 주소로 접속할 수 없습니다. [S] → [5]에서 재발급 후 재시작하세요."
	}
	return ""
}

func (ep endpoints) info(addr string) string {
	local := localCertificateIPs(localPrefixes())
	info := "내부망\r\n" + access(addr, ep.inside.Leaf, local)
	if len(ep.internalCIDRs) > 0 {
		var values []string
		for _, p := range ep.internalCIDRs {
			values = append(values, p.String())
		}
		info += "\r\n추가 내부망 대역: " + strings.Join(values, ", ")
	}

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
