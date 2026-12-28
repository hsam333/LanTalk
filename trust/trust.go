// Package trust implements the shared desktop TLS policy. Discovery never sends HTTP.
package trust

import (
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"net"
	"slices"
	"strings"
	"time"
)

func Fingerprint(c *x509.Certificate) string {
	h := sha256.Sum256(c.Raw)
	return strings.ToUpper(hex.EncodeToString(h[:]))
}
func selfSigned(c *x509.Certificate) bool {
	return bytes.Equal(c.RawIssuer, c.RawSubject) && c.CheckSignature(c.SignatureAlgorithm, c.RawTBSCertificate, c.Signature) == nil
}
func verify(chain []*x509.Certificate, host string, roots *x509.CertPool) error {
	if len(chain) == 0 {
		return errors.New("서버 인증서 누락")
	}
	c := chain[0]
	if c.IsCA || !slices.Contains(c.ExtKeyUsage, x509.ExtKeyUsageServerAuth) {
		return errors.New("서버 인증 용도 오류")
	}
	intermediates := x509.NewCertPool()
	if selfSigned(c) {
		roots = x509.NewCertPool()
		roots.AddCert(c)
	} else {
		for _, issuer := range chain[1:] {
			intermediates.AddCert(issuer)
		}
	}
	_, e := c.Verify(x509.VerifyOptions{DNSName: host, Roots: roots, Intermediates: intermediates, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}})
	return e
}
func check(c *x509.Certificate, host string) error { return verify([]*x509.Certificate{c}, host, nil) }
func Probe(addr string) (*x509.Certificate, error) { return probe(addr, nil) }
func probe(addr string, roots *x509.CertPool) (*x509.Certificate, error) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	// Only the credential-free probe needs to choose between system roots
	// and self-signed TOFU at handshake time. Always verify before approval.
	c, err := tls.DialWithDialer(&net.Dialer{Timeout: 5 * time.Second}, "tcp", addr, &tls.Config{
		ServerName: host, MinVersion: tls.VersionTLS13, InsecureSkipVerify: true,
		VerifyConnection: func(s tls.ConnectionState) error { return verify(s.PeerCertificates, host, roots) },
	})
	if err != nil {
		return nil, err
	}
	defer c.Close()
	return c.ConnectionState().PeerCertificates[0], nil
}
func Pinned(host string, c *x509.Certificate) *tls.Config {
	config := &tls.Config{MinVersion: tls.VersionTLS13, ServerName: host}
	if selfSigned(c) {
		config.RootCAs = x509.NewCertPool()
		config.RootCAs.AddCert(c)
	}
	// Standard TLS verification (system roots for CA chains) runs before this check.
	config.VerifyConnection = func(s tls.ConnectionState) error {
		if len(s.VerifiedChains) == 0 || len(s.PeerCertificates) == 0 || !s.PeerCertificates[0].Equal(c) || c.IsCA || !slices.Contains(c.ExtKeyUsage, x509.ExtKeyUsageServerAuth) {
			return &tls.CertificateVerificationError{UnverifiedCertificates: s.PeerCertificates, Err: errors.New("인증서 지문 또는 서버 용도 변경")}
		}
		return nil
	}
	return config
}
